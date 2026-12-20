//! Now playing and media keys of the audiobook player (ADR 0011 point 8): macOS through
//! `MPNowPlayingInfoCenter` and `MPRemoteCommandCenter` (`objc2-media-player`), Windows (System Media
//! Transport Controls, on the main window's handle) and Linux (MPRIS over D-Bus) through `souvlaki`.
//!
//! [`Controls`] is created and used on the main thread only (the player hands updates over with
//! `run_on_main_thread`), and only once a book is loaded: until then the media keys stay with
//! other players. The system's requests arrive as [`Action`]s on the callback, on whatever thread
//! the system uses; the callback must not block.

/// What the media keys and the system's controls ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Play,
    Pause,
    Toggle,
    NextChapter,
    PreviousChapter,
    /// Relative skip (ms; negative goes back).
    Skip(i64),
    /// Absolute position (ms).
    Seek(u64),
}

/// Skips of the media keys (the app's defaults: −15 s, +30 s).
pub const SKIP_FORWARD_MS: i64 = 30_000;
pub const SKIP_BACK_MS: i64 = 15_000;

/// What the system shows.
#[derive(Debug, Clone, PartialEq)]
pub struct NowPlaying {
    pub title: String,
    pub author: Option<String>,
    pub chapter: Option<String>,
    pub duration_ms: u64,
    pub position_ms: u64,
    /// Speed while playing.
    pub rate: f64,
    pub playing: bool,
}

pub use imp::Controls;

#[cfg(target_os = "macos")]
mod imp {
    use super::{Action, NowPlaying, SKIP_BACK_MS, SKIP_FORWARD_MS};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString};
    use objc2_media_player::{
        MPChangePlaybackPositionCommandEvent, MPMediaItemPropertyAlbumTitle, MPMediaItemPropertyArtist, MPMediaItemPropertyPlaybackDuration, MPMediaItemPropertyTitle,
        MPNowPlayingInfoCenter, MPNowPlayingInfoMediaType, MPNowPlayingInfoPropertyDefaultPlaybackRate, MPNowPlayingInfoPropertyElapsedPlaybackTime,
        MPNowPlayingInfoPropertyMediaType, MPNowPlayingInfoPropertyPlaybackRate, MPNowPlayingPlaybackState, MPRemoteCommand, MPRemoteCommandCenter,
        MPRemoteCommandEvent, MPRemoteCommandHandlerStatus,
    };
    use std::ptr::NonNull;
    use std::sync::Arc;

    pub struct Controls {
        /// Commands with the target each handler got (removed on drop).
        targets: Vec<(Retained<MPRemoteCommand>, Retained<AnyObject>)>,
    }

    impl Controls {
        /// Registers the handlers. Main thread only; `_window` is not needed on macOS.
        pub fn new(_window: Option<*mut std::ffi::c_void>, on_action: impl Fn(Action) + Send + Sync + 'static) -> Option<Controls> {
            let on_action: Arc<dyn Fn(Action) + Send + Sync> = Arc::new(on_action);
            let mut targets = Vec::new();
            // SAFETY: MediaPlayer calls on the main thread with live objects; the handlers only
            // read their event and call `on_action`, which never blocks.
            unsafe {
                let center = MPRemoteCommandCenter::sharedCommandCenter();
                let fixed = |command: Retained<MPRemoteCommand>, action: Action, targets: &mut Vec<_>| {
                    let f = Arc::clone(&on_action);
                    let block = RcBlock::new(move |_: NonNull<MPRemoteCommandEvent>| {
                        f(action);
                        MPRemoteCommandHandlerStatus::Success
                    });
                    command.setEnabled(true);
                    let target = command.addTargetWithHandler(&block);
                    targets.push((command, target));
                };
                fixed(center.playCommand(), Action::Play, &mut targets);
                fixed(center.pauseCommand(), Action::Pause, &mut targets);
                fixed(center.togglePlayPauseCommand(), Action::Toggle, &mut targets);
                fixed(center.nextTrackCommand(), Action::NextChapter, &mut targets);
                fixed(center.previousTrackCommand(), Action::PreviousChapter, &mut targets);
                let forward = center.skipForwardCommand();
                forward.setPreferredIntervals(&NSArray::from_retained_slice(&[NSNumber::new_f64(SKIP_FORWARD_MS as f64 / 1000.0)]));
                fixed(Retained::into_super(forward), Action::Skip(SKIP_FORWARD_MS), &mut targets);
                let back = center.skipBackwardCommand();
                back.setPreferredIntervals(&NSArray::from_retained_slice(&[NSNumber::new_f64(SKIP_BACK_MS as f64 / 1000.0)]));
                fixed(Retained::into_super(back), Action::Skip(-SKIP_BACK_MS), &mut targets);
                // Dragging the progress bar of the system's controls.
                let position = Retained::into_super(center.changePlaybackPositionCommand());
                let f = Arc::clone(&on_action);
                let block = RcBlock::new(move |event: NonNull<MPRemoteCommandEvent>| {
                    let event = event.cast::<MPChangePlaybackPositionCommandEvent>();
                    let secs = event.as_ref().positionTime();
                    if secs.is_finite() && secs >= 0.0 {
                        f(Action::Seek((secs * 1000.0).round() as u64));
                        MPRemoteCommandHandlerStatus::Success
                    } else {
                        MPRemoteCommandHandlerStatus::CommandFailed
                    }
                });
                position.setEnabled(true);
                let target = position.addTargetWithHandler(&block);
                targets.push((position, target));
            }
            Some(Controls { targets })
        }

        pub fn show(&mut self, np: &NowPlaying) {
            // SAFETY: main thread; the dictionary holds only NSString and NSNumber values.
            unsafe {
                let base: [&NSString; 6] = [MPMediaItemPropertyTitle, MPMediaItemPropertyPlaybackDuration, MPNowPlayingInfoPropertyElapsedPlaybackTime, MPNowPlayingInfoPropertyPlaybackRate, MPNowPlayingInfoPropertyDefaultPlaybackRate, MPNowPlayingInfoPropertyMediaType];
                let mut keys = base.to_vec();
                let title = NSString::from_str(&np.title);
                let duration = NSNumber::new_f64(np.duration_ms as f64 / 1000.0);
                let elapsed = NSNumber::new_f64(np.position_ms as f64 / 1000.0);
                let rate = NSNumber::new_f64(if np.playing { np.rate } else { 0.0 });
                let default_rate = NSNumber::new_f64(1.0);
                let media_type = NSNumber::new_usize(MPNowPlayingInfoMediaType::Audio.0);
                let author = np.author.as_deref().map(NSString::from_str);
                let chapter = np.chapter.as_deref().map(NSString::from_str);
                let base: [&AnyObject; 6] = [&title, &duration, &elapsed, &rate, &default_rate, &media_type];
                let mut values = base.to_vec();
                if let Some(a) = author.as_deref() {
                    keys.push(MPMediaItemPropertyArtist);
                    values.push(a);
                }
                if let Some(c) = chapter.as_deref() {
                    keys.push(MPMediaItemPropertyAlbumTitle);
                    values.push(c);
                }
                let info = NSDictionary::from_slices(&keys, &values);
                let center = MPNowPlayingInfoCenter::defaultCenter();
                center.setNowPlayingInfo(Some(&info));
                center.setPlaybackState(if np.playing { MPNowPlayingPlaybackState::Playing } else { MPNowPlayingPlaybackState::Paused });
            }
        }

        pub fn clear(&mut self) {
            // SAFETY: main thread.
            unsafe {
                let center = MPNowPlayingInfoCenter::defaultCenter();
                center.setNowPlayingInfo(None);
                center.setPlaybackState(MPNowPlayingPlaybackState::Stopped);
            }
        }

        /// What the system holds now: (keys of the now-playing info, playing). QA builds read it back.
        pub fn shown(&self) -> (usize, bool) {
            // SAFETY: main thread.
            unsafe {
                let center = MPNowPlayingInfoCenter::defaultCenter();
                (center.nowPlayingInfo().map_or(0, |d| d.count()), center.playbackState() == MPNowPlayingPlaybackState::Playing)
            }
        }
    }

    impl Drop for Controls {
        fn drop(&mut self) {
            // SAFETY: main thread; each target came from this command.
            unsafe {
                for (command, target) in self.targets.drain(..) {
                    command.removeTarget(Some(&target));
                    command.setEnabled(false);
                }
            }
            self.clear();
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::{Action, NowPlaying, SKIP_BACK_MS, SKIP_FORWARD_MS};
    use souvlaki::{MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig, SeekDirection};
    use std::time::Duration;

    pub struct Controls {
        inner: MediaControls,
        shown: (usize, bool),
    }

    /// The player's action for a system request (none for volume, raise, quit and the like).
    pub fn action_of(event: MediaControlEvent) -> Option<Action> {
        Some(match event {
            MediaControlEvent::Play => Action::Play,
            MediaControlEvent::Pause | MediaControlEvent::Stop => Action::Pause,
            MediaControlEvent::Toggle => Action::Toggle,
            MediaControlEvent::Next => Action::NextChapter,
            MediaControlEvent::Previous => Action::PreviousChapter,
            MediaControlEvent::Seek(SeekDirection::Forward) => Action::Skip(SKIP_FORWARD_MS),
            MediaControlEvent::Seek(SeekDirection::Backward) => Action::Skip(-SKIP_BACK_MS),
            MediaControlEvent::SeekBy(SeekDirection::Forward, d) => Action::Skip(d.as_millis().min(i64::MAX as u128) as i64),
            MediaControlEvent::SeekBy(SeekDirection::Backward, d) => Action::Skip(-(d.as_millis().min(i64::MAX as u128) as i64)),
            MediaControlEvent::SetPosition(MediaPosition(at)) => Action::Seek(at.as_millis().min(u64::MAX as u128) as u64),
            _ => return None,
        })
    }

    impl Controls {
        /// Attaches to the system. Windows needs the main window's handle (`window`); Linux needs a
        /// session bus. Main thread only.
        pub fn new(window: Option<*mut std::ffi::c_void>, on_action: impl Fn(Action) + Send + Sync + 'static) -> Option<Controls> {
            if cfg!(windows) && window.is_none() {
                return None;
            }
            let config = PlatformConfig { display_name: "Socinus Studio", dbus_name: "socinus_studio", hwnd: window };
            let mut inner = MediaControls::new(config).map_err(|e| log::warn!("media controls: {e:?}")).ok()?;
            inner
                .attach(move |event| {
                    if let Some(action) = action_of(event) {
                        on_action(action);
                    }
                })
                .map_err(|e| log::warn!("media controls: {e:?}"))
                .ok()?;
            Some(Controls { inner, shown: (0, false) })
        }

        pub fn show(&mut self, np: &NowPlaying) {
            let metadata = MediaMetadata { title: Some(&np.title), artist: np.author.as_deref(), album: np.chapter.as_deref(), cover_url: None, duration: Some(Duration::from_millis(np.duration_ms)) };
            if let Err(e) = self.inner.set_metadata(metadata) {
                log::debug!("media controls: {e:?}");
            }
            let progress = Some(MediaPosition(Duration::from_millis(np.position_ms)));
            let playback = if np.playing { MediaPlayback::Playing { progress } } else { MediaPlayback::Paused { progress } };
            if let Err(e) = self.inner.set_playback(playback) {
                log::debug!("media controls: {e:?}");
            }
            self.shown = (2 + usize::from(np.author.is_some()) + usize::from(np.chapter.is_some()), np.playing);
        }

        pub fn clear(&mut self) {
            if let Err(e) = self.inner.set_playback(MediaPlayback::Stopped) {
                log::debug!("media controls: {e:?}");
            }
            self.shown = (0, false);
        }

        /// What was last handed to the system: (fields shown, playing).
        pub fn shown(&self) -> (usize, bool) {
            self.shown
        }
    }
}

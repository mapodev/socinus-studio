//! CPU load for the stats dock of the Live Studio (1.0.0 package P, `src/live/ui/StatsPanel.tsx`):
//! the share of time all cores of the computer were busy since the window's previous call. The
//! compositor, the encoders and the web view run in the web engine's own processes, not in the
//! app's, so the whole machine is the figure that says whether a broadcast has headroom (other apps
//! included, as in Activity Monitor or Task Manager).

use parking_lot::Mutex;
use serde::Serialize;
use tauri::Webview;

use crate::content::{ContentError, Result};
use crate::live::WINDOW_LABEL;

/// Busy and total time of all cores since boot (units differ per system; only differences count).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticks {
    busy: u64,
    total: u64,
}

/// What the stats dock shows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuLoad {
    /// Percent of all cores busy since the previous call (0–100); `None` on the first call and
    /// where the system does not tell.
    pub percent: Option<f32>,
    /// Logical cores.
    pub cores: u32,
}

static LAST: Mutex<Option<Ticks>> = Mutex::new(None);

/// Busy share between two readings in percent; `None` when no time passed or a counter went back
/// (wrapped around or reset).
fn load_between(prev: Ticks, now: Ticks) -> Option<f32> {
    let total = now.total.checked_sub(prev.total)?;
    let busy = now.busy.checked_sub(prev.busy)?;
    if total == 0 || busy > total {
        return None;
    }
    Some((busy as f64 * 100.0 / total as f64) as f32)
}

/// macOS: `host_statistics(HOST_CPU_LOAD_INFO)`, the user, system, idle and nice ticks of all CPUs.
#[cfg(target_os = "macos")]
#[allow(deprecated)] // libc points to the `mach2` crate for the Mach calls; the calls are the same.
fn ticks() -> Option<Ticks> {
    use std::sync::OnceLock;
    // One send right to the host port for the life of the app (each `mach_host_self` adds one).
    static HOST: OnceLock<libc::mach_port_t> = OnceLock::new();
    let host = *HOST.get_or_init(|| unsafe { libc::mach_host_self() });
    let mut info = libc::host_cpu_load_info { cpu_ticks: [0; libc::CPU_STATE_MAX as usize] };
    let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;
    // SAFETY: `info` is a `host_cpu_load_info` and `count` its size in `integer_t`s, as the call wants.
    let r = unsafe { libc::host_statistics(host, libc::HOST_CPU_LOAD_INFO, &mut info as *mut _ as libc::host_info_t, &mut count) };
    if r != libc::KERN_SUCCESS {
        return None;
    }
    let t = info.cpu_ticks.map(u64::from);
    let busy = t[libc::CPU_STATE_USER as usize] + t[libc::CPU_STATE_SYSTEM as usize] + t[libc::CPU_STATE_NICE as usize];
    Some(Ticks { busy, total: busy + t[libc::CPU_STATE_IDLE as usize] })
}

/// Linux: the first line of `/proc/stat` (user nice system idle iowait irq softirq steal …).
#[cfg(target_os = "linux")]
fn ticks() -> Option<Ticks> {
    let text = std::fs::read_to_string("/proc/stat").ok()?;
    parse_proc_stat(&text)
}

#[cfg(any(target_os = "linux", test))]
fn parse_proc_stat(text: &str) -> Option<Ticks> {
    let line = text.lines().next()?;
    let mut parts = line.split_whitespace();
    if parts.next()? != "cpu" {
        return None;
    }
    let v: Vec<u64> = parts.take(8).map(|p| p.parse().unwrap_or(0)).collect();
    if v.len() < 4 {
        return None;
    }
    let at = |i: usize| v.get(i).copied().unwrap_or(0);
    let idle = at(3) + at(4);
    let busy = at(0) + at(1) + at(2) + at(5) + at(6) + at(7);
    Some(Ticks { busy, total: busy + idle })
}

/// Windows: `GetSystemTimes` (idle, kernel including idle, user) in 100 ns units.
#[cfg(windows)]
fn ticks() -> Option<Ticks> {
    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
    }
    let (mut idle, mut kernel, mut user) = (FileTime::default(), FileTime::default(), FileTime::default());
    // SAFETY: three valid out pointers to FILETIME-shaped structs.
    if unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) } == 0 {
        return None;
    }
    let n = |f: &FileTime| (u64::from(f.high) << 32) | u64::from(f.low);
    let total = n(&kernel) + n(&user);
    Some(Ticks { busy: total.saturating_sub(n(&idle)), total })
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn ticks() -> Option<Ticks> {
    None
}

fn cores() -> u32 {
    std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1)
}

/// The load since the previous reading, and this reading kept for the next call.
fn sample(last: &mut Option<Ticks>, now: Option<Ticks>) -> Option<f32> {
    let percent = match (*last, now) {
        (Some(prev), Some(now)) => load_between(prev, now),
        _ => None,
    };
    if now.is_some() {
        *last = now;
    }
    percent
}

/// The computer's CPU load since the previous call (the stats dock asks about once a second).
#[tauri::command]
pub async fn live_cpu(webview: Webview) -> Result<CpuLoad> {
    if webview.label() != WINDOW_LABEL {
        return Err(ContentError::Other("[live] command only in the Live Studio window".into()));
    }
    let percent = sample(&mut LAST.lock(), ticks());
    Ok(CpuLoad { percent, cores: cores() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_is_the_busy_share_of_the_time_between_two_readings() {
        let a = Ticks { busy: 100, total: 400 };
        assert_eq!(load_between(a, Ticks { busy: 150, total: 500 }), Some(50.0));
        assert_eq!(load_between(a, Ticks { busy: 100, total: 500 }), Some(0.0));
        assert_eq!(load_between(a, Ticks { busy: 200, total: 500 }), Some(100.0));
        // No time passed, a counter went back (wrapped or reset), more busy than total time.
        assert_eq!(load_between(a, a), None);
        assert_eq!(load_between(a, Ticks { busy: 90, total: 500 }), None);
        assert_eq!(load_between(a, Ticks { busy: 300, total: 450 }), None);
    }

    #[test]
    fn the_first_reading_has_no_load_and_a_missing_one_keeps_the_last() {
        let mut last = None;
        assert_eq!(sample(&mut last, Some(Ticks { busy: 10, total: 100 })), None);
        assert_eq!(sample(&mut last, None), None);
        assert_eq!(last, Some(Ticks { busy: 10, total: 100 }));
        assert_eq!(sample(&mut last, Some(Ticks { busy: 30, total: 200 })), Some(20.0));
    }

    #[test]
    fn proc_stat_counts_iowait_as_idle_and_irq_and_steal_as_busy() {
        let text = "cpu  10 2 3 50 5 1 1 1 0 0\ncpu0 5 1 1 25 2 0 0 0 0 0\n";
        assert_eq!(parse_proc_stat(text), Some(Ticks { busy: 18, total: 73 }));
        assert_eq!(parse_proc_stat("intr 1 2 3\n"), None);
        assert_eq!(parse_proc_stat("cpu 1 2\n"), None);
    }

    /// The real counters of this machine move forward and give a share between 0 and 100.
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    #[test]
    fn this_system_reports_its_cpu_time() {
        let a = ticks().expect("cpu ticks");
        assert!(a.busy <= a.total && a.total > 0);
        let spin = std::time::Instant::now();
        while spin.elapsed() < std::time::Duration::from_millis(60) {
            std::hint::black_box(spin.elapsed());
        }
        let b = ticks().expect("cpu ticks");
        assert!(b.total >= a.total && b.busy >= a.busy);
        if let Some(p) = load_between(a, b) {
            assert!((0.0..=100.0).contains(&p), "{p}");
        }
        assert!(cores() >= 1);
    }
}

/**
 * Platform presets of the Live Studio's destinations (1.0.0 package J, docs/livestream/PLAN.md §8
 * and §12): YouTube (16:9 and the 9:16 Shorts stream), TikTok, Twitch, Facebook, Instagram, Kick,
 * LinkedIn, X and any RTMP(S) server.
 *
 * Each preset holds the platform's ingest server (RTMPS where the platform offers it; empty where
 * it hands one out per account or broadcast, and the hint says where), the picture orientation it
 * wants, the encoder settings it documents (the first is the one "Apply" uses), its limits and its
 * hints (where server and key come from, who may stream). Every fact comes from the platform's own
 * documentation, cited with the date it was read; platforms change these often, so servers stay
 * editable and limits only warn.
 *
 * The encoders are shared per canvas format: every destination routed to a format gets the same
 * picture, frame rate and bitrate. Limits are therefore checked per route (`routeIssues`), and a
 * format can be fitted to every destination on it (`fitFormat`). The key-frame interval is the
 * encoder's (`KEYFRAME_SECONDS`, 2 s, which every platform here accepts).
 */
import type { LivePreset } from '../ipc/api';
import { scaledOutput, MAX_SIDE, MIN_SIDE, orientationOf, type CanvasFormat, type Orientation } from './scene/model';

/** What the encoders and Rust accept (`commands/live.rs::check_start`, `scene/model.ts::cleanFormat`). */
export const ENCODER = { maxFps: 60, minKbps: 300, maxKbps: 51_000 } as const;

/** Encoder settings a platform documents: shorter picture side (1080 = 1920×1080 or 1080×1920), frame rate, video bitrate. */
export interface PlatformSetting {
  shortSide: number;
  fps: number;
  kbps: number;
}

/** A bitrate range a platform documents for pictures up to `shortSide` at up to `fps`. */
export interface BitrateRange {
  shortSide: number;
  fps: number;
  minKbps: number;
  /** Absent: no upper limit documented for this row. */
  maxKbps?: number;
}

export interface PlatformLimits {
  /** Largest shorter picture side. */
  maxShortSide: number;
  maxFps: number;
  /** Highest video bitrate the platform takes (or recommends at most). */
  maxKbps: number;
  /** Ranges per size and frame rate; the smallest row covering a format applies. */
  ranges?: readonly BitrateRange[];
  /** Longest key-frame interval it accepts, in seconds. */
  maxKeyframeSeconds: number;
  /** Highest AAC bitrate, where documented. */
  maxAudioKbps?: number;
}

export type PlatformHint = 'where' | 'who' | 'note';

export interface Platform {
  id: LivePreset;
  /** Brand name, the same in every language (`custom` is translated: `live.preset.custom`). */
  name: string;
  /** Default server URL; '' when the platform gives each account or broadcast its own. */
  server: string;
  /** The platform takes RTMPS only: an `rtmp://` URL cannot work. */
  rtmpsOnly: boolean;
  /** Picture orientation the platform shows; null = any. */
  orientation: Orientation | null;
  /** Documented settings; the first is the recommended one. */
  settings: readonly PlatformSetting[];
  limits: PlatformLimits;
  /** Hint texts `live.platform.<id>.<hint>`. */
  hints: readonly PlatformHint[];
}

export const PLATFORMS: readonly Platform[] = [
  {
    // Read 2026-12-19:
    // - Server: YouTube Studio's Live Control Room shows the RTMPS URL behind the lock icon of the
    //   stream URL field ("click the lock icon to show the RTMPS URL"), port 443:
    //   https://support.google.com/youtube/answer/10364924 (the article uses a placeholder host;
    //   rtmps://a.rtmps.youtube.com/live2 is the address the Live Control Room shows, also the
    //   default of `live::config::Preset::default_server`); API: `rtmpsIngestionAddress`,
    //   https://developers.google.com/youtube/v3/live/guides/rtmps-ingestion
    // - Settings: up to 60 fps; H.264 1080p30 14 Mbps (min 5), 1080p60 17 (min 6), 720p 8 (min 3),
    //   1440p and 2160p up to 50 Mbps; key frame "Recommended 2 seconds", "Do not exceed 4
    //   seconds"; audio AAC or MP3, 128 kbps stereo: https://support.google.com/youtube/answer/2853702
    // - Who: "You must be at least 16 years old to live stream", verified channel, no live
    //   restrictions in the past 90 days: https://support.google.com/youtube/answer/9227509
    id: 'youtube',
    name: 'YouTube',
    server: 'rtmps://a.rtmps.youtube.com/live2',
    rtmpsOnly: false,
    orientation: 'landscape',
    settings: [
      { shortSide: 1080, fps: 30, kbps: 14_000 },
      { shortSide: 1080, fps: 60, kbps: 17_000 },
      { shortSide: 720, fps: 30, kbps: 8_000 },
      { shortSide: 720, fps: 60, kbps: 8_000 },
      { shortSide: 1440, fps: 30, kbps: 21_000 },
    ],
    limits: {
      maxShortSide: 2160,
      maxFps: 60,
      maxKbps: ENCODER.maxKbps,
      ranges: [
        { shortSide: 720, fps: 60, minKbps: 3_000 },
        { shortSide: 1080, fps: 30, minKbps: 5_000 },
        { shortSide: 1080, fps: 60, minKbps: 6_000 },
        { shortSide: 1440, fps: 30, minKbps: 7_000 },
        { shortSide: 1440, fps: 60, minKbps: 8_000 },
        { shortSide: 2160, fps: 30, minKbps: 11_000 },
        { shortSide: 2160, fps: 60, minKbps: 14_000 },
      ],
      maxKeyframeSeconds: 4,
    },
    hints: ['where', 'who'],
  },
  {
    // Read 2026-12-19: https://support.google.com/youtube/answer/9227509 — dual format: from a
    // third-party encoder over RTMP(S), "Select the Stream key dropdown to choose your second
    // stream key" for the vertical stream; "You can't add the vertical format once the stream has
    // started"; "a limit of 10 active streams allowed per channel and 3 active streams per stream
    // key". No vertical resolution or bitrate of its own: the 720p row of answer/2853702 applies.
    id: 'youtubeShorts',
    name: 'YouTube Shorts',
    server: 'rtmps://a.rtmps.youtube.com/live2',
    rtmpsOnly: false,
    orientation: 'portrait',
    settings: [
      { shortSide: 720, fps: 30, kbps: 8_000 },
      { shortSide: 1080, fps: 30, kbps: 14_000 },
    ],
    limits: {
      maxShortSide: 2160,
      maxFps: 60,
      maxKbps: ENCODER.maxKbps,
      ranges: [
        { shortSide: 720, fps: 60, minKbps: 3_000 },
        { shortSide: 1080, fps: 30, minKbps: 5_000 },
        { shortSide: 1080, fps: 60, minKbps: 6_000 },
      ],
      maxKeyframeSeconds: 4,
    },
    hints: ['where', 'who'],
  },
  {
    // Read 2026-12-19:
    // - No public server: a server URL and key appear only for accounts TikTok has granted access,
    //   in LIVE Center → Producer (TikTok has published no rules; keys are reported to change per
    //   session). LIVE needs age 18+ "and certain other criteria, including follower requirements":
    //   https://newsroom.tiktok.com/tiktoklive
    // - Quality (TikTok LIVE Studio help): 1080p, 30 FPS, 4,000 kbps; 720p "Recommended for most
    //   scenarios", 30 fps "Recommended for most content", 60 fps for gaming:
    //   https://www.tiktok.com/live/studio/help/article/Before-you-go-LIVE/Set-up-LIVE-Studio-in-10-minutes?lang=en,
    //   https://www.tiktok.com/live/studio/help/article/Enhance-visuals/Adjust-LIVE-quality-for-smooth-and-clear-video?lang=en
    //   No maximum bitrate or key-frame interval documented (2 s and YouTube's 4 s bound assumed).
    id: 'tiktok',
    name: 'TikTok',
    server: '',
    rtmpsOnly: false,
    orientation: 'portrait',
    settings: [{ shortSide: 1080, fps: 30, kbps: 4_000 }],
    limits: { maxShortSide: 1080, maxFps: 60, maxKbps: ENCODER.maxKbps, maxKeyframeSeconds: 4 },
    hints: ['where', 'who'],
  },
  {
    // Read 2026-12-19:
    // - Server: Twitch's ingest list (Get Ingest Server API, https://ingest.twitch.tv/ingests,
    //   linked from https://dev.twitch.tv/docs/video-broadcast/) — entry "Default":
    //   url_template_secure "rtmps://ingest.global-contribute.live-video.net/app/{stream_key}".
    // - Settings: 1080p 60 or 50 fps 6000 kbps, 1080p 25 or 30 fps 4500, 720p60 4500, 720p30 3000,
    //   CBR, "Keyframe Interval: 2 seconds"; "Maximum audio bit rate: 160 kbps (AAC)":
    //   https://help.twitch.tv/articles/en_US/Knowledge/broadcasting-guidelines — 6000 kbps is the
    //   highest of these H.264 settings (more only with Enhanced Broadcasting, which Studio does
    //   not speak). Dual format (vertical) and 2K need Enhanced Broadcasting:
    //   https://blog.twitch.tv/en/2026/06/17/introducing-dual-format-and-2k-streaming-on-twitch/
    id: 'twitch',
    name: 'Twitch',
    server: 'rtmps://ingest.global-contribute.live-video.net/app',
    rtmpsOnly: false,
    orientation: 'landscape',
    settings: [
      { shortSide: 1080, fps: 60, kbps: 6_000 },
      { shortSide: 1080, fps: 30, kbps: 4_500 },
      { shortSide: 720, fps: 60, kbps: 4_500 },
      { shortSide: 720, fps: 30, kbps: 3_000 },
    ],
    limits: { maxShortSide: 1080, maxFps: 60, maxKbps: 6_000, maxKeyframeSeconds: 2, maxAudioKbps: 160 },
    hints: ['where', 'who'],
  },
  {
    // Read 2026-12-19:
    // - Server: per live video (`secure_stream_url` of the Live Video API; Live Producer shows it
    //   with the key); "Your app must produce a live RTMPS stream":
    //   https://developers.facebook.com/docs/live-video-api/guides/streaming
    // - Settings: RTMPS, H.264; 1080p60 4,500–9,000 kbps, 1080p30 3,000–6,000, 720p60 2,250–6,000,
    //   720p30 1,500–4,000; key frame 2 s, "Do not exceed 4 seconds"; AAC 128 kbps preferred, at
    //   most 256; at most 8 hours: https://developers.facebook.com/docs/live-video-api/reference
    id: 'facebook',
    name: 'Facebook',
    server: '',
    rtmpsOnly: true,
    orientation: 'landscape',
    settings: [
      { shortSide: 1080, fps: 30, kbps: 6_000 },
      { shortSide: 1080, fps: 60, kbps: 9_000 },
      { shortSide: 720, fps: 30, kbps: 4_000 },
      { shortSide: 720, fps: 60, kbps: 6_000 },
    ],
    limits: {
      maxShortSide: 1080,
      maxFps: 60,
      maxKbps: 9_000,
      ranges: [
        { shortSide: 720, fps: 30, minKbps: 1_500, maxKbps: 4_000 },
        { shortSide: 720, fps: 60, minKbps: 2_250, maxKbps: 6_000 },
        { shortSide: 1080, fps: 30, minKbps: 3_000, maxKbps: 6_000 },
        { shortSide: 1080, fps: 60, minKbps: 4_500, maxKbps: 9_000 },
      ],
      maxKeyframeSeconds: 4,
      maxAudioKbps: 256,
    },
    hints: ['where', 'note'],
  },
  {
    // Read 2026-12-19: https://about.instagram.com/blog/tips-and-tricks/instagram-live-producer/ —
    // "Live Producer is limited access at this time", only on instagram.com; "The stream key is
    // not static, and will refresh each time you use Live Producer"; "Resolution: 720x1280", 9:16
    // "(recommended but not required)", 30 fps (60 if desired), "Video bitrate range: 2,250–6,000
    // Kbps", audio up to 256 kbps; no guests, co-hosts or moderation. No key-frame interval given
    // (YouTube's 4 s bound assumed).
    id: 'instagram',
    name: 'Instagram',
    server: '',
    rtmpsOnly: false,
    orientation: 'portrait',
    settings: [{ shortSide: 720, fps: 30, kbps: 4_000 }],
    limits: {
      maxShortSide: 1080,
      maxFps: 60,
      maxKbps: 6_000,
      ranges: [{ shortSide: 2160, fps: 60, minKbps: 2_250, maxKbps: 6_000 }],
      maxKeyframeSeconds: 4,
      maxAudioKbps: 256,
    },
    hints: ['where', 'who'],
  },
  {
    // Read 2026-12-19: https://help.kick.com/en/articles/7066931-how-to-stream-on-kick-com — stream
    // URL and key in the creator dashboard; "KICK supports a bitrate of up to 8,000 kbps", at most
    // 1920×1080 and 60 fps, CBR, H.264, key frame 2 s. The URL is per account (an RTMPS
    // `….global-contribute.live-video.net:443/app` host in
    // https://help.kick.com/en/articles/14994318-obs-or-streamlabs-not-connecting-to-kick).
    // Recommended 1080p60 6,000–8,000 kbps:
    // https://help.kick.com/en/articles/15159752-settings-and-stream-quality-on-the-kick-go-live-app
    id: 'kick',
    name: 'Kick',
    server: '',
    rtmpsOnly: false,
    orientation: 'landscape',
    settings: [{ shortSide: 1080, fps: 60, kbps: 6_000 }],
    limits: { maxShortSide: 1080, maxFps: 60, maxKbps: 8_000, maxKeyframeSeconds: 2 },
    hints: ['where'],
  },
  {
    // Read 2026-12-19:
    // - Server: per event (Events → Media Studio → "Get key": ingest URL and stream key; Pages
    //   also have a persistent key); "We support both RTMP and RTMPS":
    //   https://www.linkedin.com/help/linkedin/answer/128901
    // - Settings: "720p Recommended; 1080p Maximum", 30 fps, key frame every 2 s, "3.5 Mbps
    //   Recommended; 6 Mbps Maximum", audio 128 kbps 48 kHz:
    //   https://www.linkedin.com/help/learning/answer/128955
    // - Who: "Members and Pages with more than 150 followers and/or connections are eligible to be
    //   evaluated for LinkedIn Live access", accounts at least 30 days old in good standing, not in
    //   mainland China: https://www.linkedin.com/help/billing/answer/a568503
    id: 'linkedin',
    name: 'LinkedIn',
    server: '',
    rtmpsOnly: false,
    orientation: 'landscape',
    settings: [
      { shortSide: 720, fps: 30, kbps: 3_500 },
      { shortSide: 1080, fps: 30, kbps: 6_000 },
    ],
    limits: { maxShortSide: 1080, maxFps: 30, maxKbps: 6_000, maxKeyframeSeconds: 2 },
    hints: ['where', 'who'],
  },
  {
    // Read 2026-12-19: https://help.x.com/en/using-x/live-studio (the page refuses automated
    // fetches; figures from X's page as indexed by the search engine on that date) — server URL
    // and key per broadcast from Live Studio (successor of Media Studio Producer), RTMPS optional;
    // 1920×1080 at 60 fps recommended at 12 Mbps, at most 3840×2160 at 60 fps and 40 Mbps; key
    // frame every 3 s; AAC 128 kbps.
    id: 'x',
    name: 'X',
    server: '',
    rtmpsOnly: false,
    orientation: 'landscape',
    settings: [{ shortSide: 1080, fps: 60, kbps: 12_000 }],
    limits: { maxShortSide: 2160, maxFps: 60, maxKbps: 40_000, maxKeyframeSeconds: 3 },
    hints: ['where'],
  },
  {
    // Any RTMP(S) server with H.264 + AAC (Vimeo, Restream, an own server …): the encoder's limits.
    id: 'custom',
    name: 'Custom RTMP(S)',
    server: '',
    rtmpsOnly: false,
    orientation: null,
    settings: [],
    limits: { maxShortSide: MAX_SIDE, maxFps: ENCODER.maxFps, maxKbps: ENCODER.maxKbps, maxKeyframeSeconds: 10 },
    hints: ['where'],
  },
];

const BY_ID = new Map(PLATFORMS.map((p) => [p.id, p]));

/** The preset of `id`; unknown ids (a newer version's preset read as text) are custom. */
export function platformOf(id: string): Platform {
  return BY_ID.get(id as LivePreset) ?? BY_ID.get('custom')!;
}

/** Display name: the brand, or the translated "custom" name. */
export function platformName(p: Platform, t: (key: string) => string): string {
  return p.id === 'custom' ? t('live.preset.custom') : p.name;
}

const shortSide = (f: Pick<CanvasFormat, 'output'>) => Math.min(f.output.w, f.output.h);

/** The documented range for a picture of this size and frame rate (smallest row covering it). */
export function rangeFor(limits: PlatformLimits, side: number, fps: number): BitrateRange | null {
  let best: BitrateRange | null = null;
  for (const r of limits.ranges ?? []) {
    if (r.shortSide < side || r.fps < fps) continue;
    if (!best || r.shortSide < best.shortSide || (r.shortSide === best.shortSide && r.fps < best.fps)) best = r;
  }
  return best;
}

/** Highest bitrate the platform takes for this size and frame rate. */
export function maxKbpsFor(limits: PlatformLimits, side: number, fps: number): number {
  return Math.min(limits.maxKbps, rangeFor(limits, side, fps)?.maxKbps ?? Infinity);
}

/** Why a canvas format does not suit a platform (warnings; streaming still works). */
export type RouteIssue =
  | { kind: 'orientation'; want: Orientation; got: Orientation }
  | { kind: 'size'; max: number }
  | { kind: 'fps'; max: number }
  | { kind: 'kbps'; max: number }
  | { kind: 'kbpsLow'; min: number };

/** Issues of streaming `format` to `platform`. */
export function routeIssues(platform: Platform, format: Pick<CanvasFormat, 'output' | 'fps' | 'videoKbps'>): RouteIssue[] {
  const { limits } = platform;
  const issues: RouteIssue[] = [];
  const got = orientationOf(format.output);
  if (platform.orientation && got !== platform.orientation) issues.push({ kind: 'orientation', want: platform.orientation, got });
  const side = shortSide(format);
  if (side > limits.maxShortSide) issues.push({ kind: 'size', max: limits.maxShortSide });
  if (format.fps > limits.maxFps) issues.push({ kind: 'fps', max: limits.maxFps });
  const max = maxKbpsFor(limits, side, format.fps);
  if (format.videoKbps > max) issues.push({ kind: 'kbps', max });
  const min = rangeFor(limits, side, format.fps)?.minKbps;
  if (min !== undefined && format.videoKbps < min) issues.push({ kind: 'kbpsLow', min });
  return issues;
}

/** Whether a server URL can work for the platform (Facebook takes RTMPS only). */
export function serverAllowed(platform: Platform, server: string): boolean {
  return !platform.rtmpsOnly || !server.trim().toLowerCase().startsWith('rtmp://');
}

type FormatSettings = Pick<CanvasFormat, 'base' | 'output' | 'fps' | 'videoKbps'>;

/**
 * `format` within the limits of every platform routed to it: smaller output, lower frame rate and
 * bitrate where one of them asks for it (orientation is the user's choice and stays).
 */
export function fitFormat<F extends FormatSettings>(format: F, platforms: readonly Platform[]): F {
  if (platforms.length === 0) return format;
  const maxSide = Math.min(...platforms.map((p) => p.limits.maxShortSide));
  const output = shortSide(format) > maxSide ? scaledOutput(format.base, maxSide) : format.output;
  const fps = Math.min(format.fps, ...platforms.map((p) => p.limits.maxFps));
  const side = Math.min(output.w, output.h);
  const videoKbps = Math.min(format.videoKbps, ...platforms.map((p) => maxKbpsFor(p.limits, side, fps)));
  if (output === format.output && fps === format.fps && videoKbps === format.videoKbps) return format;
  return { ...format, output, fps, videoKbps };
}

/** `format` with a platform's documented setting, then fitted to every platform routed to it. */
export function applySetting<F extends FormatSettings>(format: F, setting: PlatformSetting, platforms: readonly Platform[]): F {
  const side = Math.min(Math.max(setting.shortSide, MIN_SIDE), MAX_SIDE);
  return fitFormat({ ...format, output: scaledOutput(format.base, side), fps: setting.fps, videoKbps: setting.kbps }, platforms);
}

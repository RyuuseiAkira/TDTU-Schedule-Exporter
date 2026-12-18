// lib/config.mjs — shared defaults (Schema v6), TDTU period schedule, Google Calendar colors, palette presets, and sync bounds.

export const SETTINGS_SCHEMA_VERSION = 6;

export const TZ = 'Asia/Ho_Chi_Minh';
export const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const CALENDAR_LIST_SCOPE = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
export const CALENDAR_MANAGE_SCOPE = 'https://www.googleapis.com/auth/calendar.calendars';

export const PORTAL_URL = 'https://stdportal.tdtu.edu.vn';
export const SCHEDULE_URL = 'https://lichhoc-lichthi.tdtu.edu.vn';
export const SURVEY_HOST = 'teaching-quality-survey.tdtu.edu.vn';

export const MOBILE_API_BASE = 'https://mobile-api.tdtu.edu.vn/TDT/';
export const MOBILE_API_DEVICE_ID_KEY = 'tdtuDeviceId';
export const MOBILE_API_SESSION_KEY = 'tdtuApiSession';
export const MOBILE_API_TIMEOUT_MS = 15000;
export const MOBILE_API_CLIENT = Object.freeze({
  model: 'TDTU-Schedule-Exporter',
  systemversion: '14',
  devicetype: 'Android',
  deviceName: 'TDTU Schedule Exporter'
});

export const CLIENT_ID_RE = /^[0-9A-Za-z._-]{5,120}\.apps\.googleusercontent\.com$/;
export const CALENDAR_ID_RE = /^(primary|[A-Za-z0-9._%+@#-]{3,255})$/;
export const OWN_CLASS_ID_RE = /^tdtu[0-9a-f]{40}$/;
export const OWN_EXAM_ID_RE = /^tdtue[0-9a-f]{40}$/;

export const MAX_EVENTS = 300;
export const MAX_DELETE = 60;
export const MAX_PURGE = 1000;
export const MAX_RANGE_DAYS = 62;
export const MAX_WEEKS_TO_COLLECT = 20;
export const MAX_SKIPPED_SESSIONS = 200;
export const MAX_SYNC_HISTORY = 10;
export const FRESHNESS_DAYS_OPTIONS = [0, 3, 7];
export const AUTO_RECHECK_HOURS_OPTIONS = [0, 6, 12, 24];
export const SYNC_CONCURRENCY = 5;
export const API_TIMEOUT_MS = 15000;
export const MAX_RETRIES = 3;
export const STATUS_THROTTLE_MS = 120;
export const TOKEN_EXPIRY_BUFFER_MS = 60 * 1000;
export const SYNC_JOB_LEASE_MS = 60 * 1000;

export const TITLE_FORMATS = ['vi', 'en', 'code-vi', 'custom'];
export const REMINDER_MODES = ['default', 'none', '10', '15', '30', '60'];
export const VIEW_MODES = ['agenda', 'grid'];
export const PNG_THEMES = ['dark', 'light'];
export const UI_THEMES = ['dark', 'light', 'system'];

export const PERIOD_TIMES = {
   1: { s: '06:50', e: '07:40' },  2: { s: '07:40', e: '08:30' },  3: { s: '08:30', e: '09:20' },
   4: { s: '09:30', e: '10:20' },  5: { s: '10:20', e: '11:10' },  6: { s: '11:10', e: '12:00' },
   7: { s: '12:45', e: '13:35' },  8: { s: '13:35', e: '14:25' },  9: { s: '14:25', e: '15:15' },
  10: { s: '15:25', e: '16:15' }, 11: { s: '16:15', e: '17:05' }, 12: { s: '17:05', e: '17:55' },
  13: { s: '18:05', e: '18:55' }, 14: { s: '18:55', e: '19:45' }, 15: { s: '19:45', e: '20:35' },
  16: { s: '20:35', e: '21:25' }
};

export const GOOGLE_COLORS = {
  lavender:  { id: '1',  hex: '#7986CB', css: 'slateblue' },
  sage:      { id: '2',  hex: '#33B679', css: 'mediumseagreen' },
  grape:     { id: '3',  hex: '#8E24AA', css: 'purple' },
  flamingo:  { id: '4',  hex: '#E67C73', css: 'salmon' },
  banana:    { id: '5',  hex: '#F6BF26', css: 'gold' },
  tangerine: { id: '6',  hex: '#F4511E', css: 'orangered' },
  peacock:   { id: '7',  hex: '#039BE5', css: 'deepskyblue' },
  graphite:  { id: '8',  hex: '#616161', css: 'dimgray' },
  blueberry: { id: '9',  hex: '#3F51B5', css: 'royalblue' },
  basil:     { id: '10', hex: '#0B8043', css: 'seagreen' },
  tomato:    { id: '11', hex: '#D50000', css: 'crimson' }
};

export const GOOGLE_COLOR_BY_ID = Object.create(null);
for (const key in GOOGLE_COLORS) {
  GOOGLE_COLOR_BY_ID[GOOGLE_COLORS[key].id] = GOOGLE_COLORS[key];
}

export const PALETTE_PRESETS = {
  distinct: ['tomato', 'peacock', 'basil', 'banana', 'grape', 'tangerine', 'blueberry', 'sage', 'flamingo', 'lavender', 'graphite'],
  vibrant:  ['tomato', 'tangerine', 'banana', 'peacock', 'grape', 'flamingo', 'basil', 'blueberry', 'sage', 'lavender', 'graphite'],
  calm:     ['sage', 'peacock', 'lavender', 'blueberry', 'basil', 'graphite', 'flamingo', 'banana', 'grape', 'tangerine', 'tomato']
};

export const DEFAULTS = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  language: 'en',
  uiTheme: 'dark',
  minimalMode: false,
  animateMascot: true,
  subjects: {
    '501042': { color: 'tomato', name: 'Phương pháp lập trình' },
    '502044': { color: 'peacock', name: 'Tổ chức máy tính' },
    '302053': { color: 'basil', name: 'Pháp luật đại cương' }
  },
  blacklist: [
    { match: '000000', name: 'Lịch học Tiếng Anh dự kiến' }
  ],
  skippedSessions: [],
  ignoreAbsent: true,
  automaticTimetable: true,
  autoPortalLogin: false,
  weeksToCollect: 2,
  showPastSemesters: false,
  upcomingOnly: true,
  freshnessDays: 7,
  autoRecheckHours: 0,
  autoRecheckNotify: false,
  showRoomHelper: true,
  defaultViewMode: 'agenda',
  pngTheme: 'dark',
  defaultColor: 'graphite',
  titleFormat: 'vi',
  titleTemplate: '',
  descriptionTemplate: '',
  classReminder: 'default',
  examReminder: 'default',
  clientId: '',
  calendarId: 'primary',
  examCalendarId: ''
};

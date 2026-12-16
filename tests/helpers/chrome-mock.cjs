// tests/helpers/chrome-mock.cjs — isolated Chrome MV3 API mock for parallel unit test files.
const { version } = require('../../manifest.json');

function installChromeMock() {
  const listeners = {
    messageListener: null,
    alarmListener: null,
    storageChangeListener: null,
    installedListener: null,
    startupListener: null,
    permissionsAddedListener: null,
    commandListener: null,
    notificationClickListener: null
  };
  const alarmCalls = { created: [], cleared: [] };
  let currentBadgeText = '';

  const onInstalled = { addListener(fn) { listeners.installedListener = fn; } };
  const onStartup = { addListener(fn) { listeners.startupListener = fn; } };
  const onMessage = { addListener(fn) { listeners.messageListener = fn; } };
  const onAlarm = { addListener(fn) { listeners.alarmListener = fn; } };
  const onStorageChanged = { addListener(fn) { listeners.storageChangeListener = fn; } };
  const onPermissionsAdded = { addListener(fn) { listeners.permissionsAddedListener = fn; } };
  const onCommand = { addListener(fn) { listeners.commandListener = fn; } };
  const onNotifClicked = { addListener(fn) { listeners.notificationClickListener = fn; } };
  const onTabUpdated = { addListener() {}, removeListener() {} };
  const onTabRemoved = { addListener() {}, removeListener() {} };

  const makeDefaultStorageArea = () => ({
    get: async () => ({}),
    set: async () => {},
    remove: async () => {}
  });

  const mockChrome = {
    runtime: {
      id: 'ext1',
      getURL: p => 'chrome-extension://ext1/' + p,
      getManifest: () => ({ version }),
      onInstalled,
      onStartup,
      onMessage
    },
    action: {
      setBadgeText(details) { currentBadgeText = details?.text ?? ''; },
      getBadgeText: async () => currentBadgeText
    },
    alarms: {
      get: async () => undefined,
      create: async (name, info) => { alarmCalls.created.push({ name, info }); },
      clear: async name => { alarmCalls.cleared.push(name); return true; },
      onAlarm
    },
    identity: {
      getRedirectURL: () => 'https://demo.chromiumapp.org/',
      launchWebAuthFlow: async () => ''
    },
    permissions: {
      contains: async () => false,
      request: async () => false,
      onAdded: onPermissionsAdded
    },
    notifications: {
      create: async id => id,
      clear: async () => true,
      onClicked: onNotifClicked
    },
    commands: {
      onCommand
    },
    tabs: {
      query: async () => [],
      create: async () => null,
      get: async () => null,
      update: async () => null,
      remove: async () => {},
      onUpdated: onTabUpdated,
      onRemoved: onTabRemoved
    },
    windows: {
      update: async () => null
    },
    scripting: {
      executeScript: async () => [{ result: null }]
    },
    storage: {
      local: makeDefaultStorageArea(),
      session: makeDefaultStorageArea(),
      onChanged: onStorageChanged
    }
  };

  function reset() {
    currentBadgeText = '';
    alarmCalls.created.length = 0;
    alarmCalls.cleared.length = 0;

    mockChrome.runtime = {
      id: 'ext1',
      getURL: p => 'chrome-extension://ext1/' + p,
      getManifest: () => ({ version }),
      onInstalled,
      onStartup,
      onMessage
    };

    mockChrome.action = {
      setBadgeText(details) { currentBadgeText = details?.text ?? ''; },
      getBadgeText: async () => currentBadgeText
    };
    mockChrome.alarms = {
      get: async () => undefined,
      create: async (name, info) => { alarmCalls.created.push({ name, info }); },
      clear: async name => { alarmCalls.cleared.push(name); return true; },
      onAlarm
    };
    mockChrome.identity = {
      getRedirectURL: () => 'https://demo.chromiumapp.org/',
      launchWebAuthFlow: async () => ''
    };
    mockChrome.permissions = {
      contains: async () => false,
      request: async () => false,
      onAdded: onPermissionsAdded
    };
    mockChrome.notifications = {
      create: async id => id,
      clear: async () => true,
      onClicked: onNotifClicked
    };
    mockChrome.commands = { onCommand };
    mockChrome.tabs = {
      query: async () => [],
      create: async () => null,
      get: async () => null,
      update: async () => null,
      remove: async () => {},
      onUpdated: onTabUpdated,
      onRemoved: onTabRemoved
    };
    mockChrome.windows = { update: async () => null };
    mockChrome.scripting = { executeScript: async () => [{ result: null }] };
    mockChrome.storage = {
      local: makeDefaultStorageArea(),
      session: makeDefaultStorageArea(),
      onChanged: onStorageChanged
    };
    globalThis.chrome = mockChrome;
  }

  globalThis.chrome = mockChrome;

  return {
    mockChrome,
    getListeners: () => ({ ...listeners }),
    getAlarmCalls: () => alarmCalls,
    getBadgeText: () => currentBadgeText,
    setBadgeText: t => { currentBadgeText = t ?? ''; },
    reset
  };
}

module.exports = { installChromeMock };

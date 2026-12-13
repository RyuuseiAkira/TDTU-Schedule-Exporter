#!/usr/bin/env node
// eink/cli.mjs — headless CLI for running, syncing, rendering, configuring, and overriding the TDTU E-Ink server.
import fs from 'node:fs';
import path from 'node:path';
import { getConfigKey, loadConfig, loadDotEnv, loadPersistedConfig, persistConfig, setConfigKey } from './config.mjs';
import { renderFrame } from './renderer.mjs';
import { loadScheduleStore, runPortalSync } from './scraper.mjs';
import { createEinkServer } from './server.mjs';
import { offsetCalendarDate, vietnamDate } from '../lib/shared.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { cmd: positionals[0] || 'help', rest: positionals.slice(1), flags };
}

function buildCliOverrides(flags) {
  const o = {};
  if (flags.host) o.host = String(flags.host);
  if (flags.port) o.port = Number(flags.port);
  if (flags['data-dir']) o.dataDir = path.resolve(String(flags['data-dir']));
  if (flags.weeks) o.scrape = { ...(o.scrape || {}), weeksToCollect: Number(flags.weeks) };
  if (flags['sync-interval']) o.scrape = { ...(o.scrape || {}), intervalMinutes: Number(flags['sync-interval']) };
  if (flags.headless === 'false') o.scrape = { ...(o.scrape || {}), headless: false };
  if (flags.lang) o.display = { ...(o.display || {}), language: String(flags.lang) };
  if (flags.invert) o.display = { ...(o.display || {}), invertBits: true };
  if (flags.mode) o.override = { ...(o.override || {}), mode: String(flags.mode) };
  return o;
}

function sampleStore() {
  const today = vietnamDate();
  const tomorrow = offsetCalendarDate(today, 1);
  const examDate = offsetCalendarDate(today, 4);
  return {
    version: 1,
    classes: [
      {
        name: 'Phương pháp lập trình',
        engName: 'Programming Methodology',
        code: '501042',
        dayOfWeek: new Date(today + 'T00:00:00Z').getUTCDay(),
        periodStart: 1,
        periodEnd: 3,
        room: 'A0403',
        group: 'Nhóm 04',
        note: '',
        absent: false,
        exactDate: today
      },
      {
        name: 'Hệ điều hành',
        engName: 'Operating Systems',
        code: '503045',
        dayOfWeek: new Date(today + 'T00:00:00Z').getUTCDay(),
        periodStart: 7,
        periodEnd: 9,
        room: 'C0201',
        group: 'Nhóm 02 - Tổ 1',
        note: '',
        absent: false,
        exactDate: today
      },
      {
        name: 'Mạng máy tính',
        engName: 'Computer Networks',
        code: '504010',
        dayOfWeek: new Date(tomorrow + 'T00:00:00Z').getUTCDay(),
        periodStart: 4,
        periodEnd: 6,
        room: 'B0305',
        group: 'Nhóm 01',
        note: 'GV dạy bù',
        absent: false,
        exactDate: tomorrow
      }
    ],
    exams: [
      {
        name: 'Cấu trúc dữ liệu & Giải thuật',
        engName: 'Data Structures & Algorithms',
        code: '502048',
        room: 'A0501',
        group: 'Nhóm 01',
        start: `${examDate}T08:00:00`,
        end: `${examDate}T09:30:00`,
        examKind: 'final',
        key: `sample|final|502048|1`
      }
    ],
    examTerm: 'HK1 2026-2027',
    lastSavedAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(),
    syncStatus: 'ok',
    lastError: '',
    lastErrorCode: ''
  };
}

function printHelp() {
  console.log(`tdtu-eink — minimal headless TDTU E-Ink server & CLI

Usage:
  node eink/cli.mjs <command> [options]

Commands:
  serve [--port 8787] [--sync-on-start]      Start HTTP server + background TDTU cron sync
  sync                                       Run one-shot TDTU portal login & schedule/exam sync
  render [--out preview.png] [--bin out.bin] Render 400x300 1-bit frame (--sample for demo data, --mode, --at)
  override <auto|classes|exams|note> [text]  Set remote display mode or desk note (--title, --ttl-min)
  config show                                Print effective config (secrets redacted)
  config get <dot.key>                       Read one config value
  config set <dot.key> <value>               Update and persist config.json
  status                                     Show stored schedule counts, sync state, and override

Global flags:
  --config <path>   Path to config.json (default: eink/config.json or CONFIG_PATH)
  --env <path>      Path to .env file (default: eink/.env)
  --data-dir <dir>  Override data directory
  --weeks <n>       Override weeks to collect (1..12)
  --lang <vi|en>    Override display language
`);
}

async function main() {
  const { cmd, rest, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'help' || cmd === '-h' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'override') {
    const mode = rest[0] || 'auto';
    if (!['auto', 'classes', 'exams', 'note'].includes(mode)) {
      throw new Error(`Invalid override mode "${mode}" (use auto|classes|exams|note)`);
    }
    loadDotEnv(flags.env || null);
    const persisted = loadPersistedConfig(flags.config || null);
    const bodyText = rest.slice(1).join(' ');
    let expiresAt = '';
    if (flags['ttl-min']) {
      const mins = Number.parseInt(String(flags['ttl-min']), 10);
      if (Number.isFinite(mins) && mins > 0) {
        expiresAt = new Date(Date.now() + mins * 60000).toISOString();
      }
    }
    const next = {
      ...persisted.config,
      override: {
        mode,
        noteTitle: flags.title ? String(flags.title) : (mode === 'note' ? (persisted.config.override.noteTitle || 'NOTE') : ''),
        noteBody: mode === 'note' ? bodyText : '',
        expiresAt
      }
    };
    persistConfig(persisted.configPath, next);
    console.log(JSON.stringify({ ok: true, configPath: persisted.configPath, override: next.override }, null, 2));
    return;
  }

  if (cmd === 'config' && rest[0] === 'set') {
    if (!rest[1] || rest[2] === undefined) {
      console.error('Usage: node eink/cli.mjs config set <dot.key> <value>');
      process.exit(1);
    }
    loadDotEnv(flags.env || null);
    const persisted = loadPersistedConfig(flags.config || null);
    const next = setConfigKey(
      persisted.config,
      rest[1],
      rest.slice(2).join(' '),
      path.dirname(persisted.configPath)
    );
    persistConfig(persisted.configPath, next);
    console.log(JSON.stringify({ ok: true, key: rest[1], value: getConfigKey(next, rest[1]), configPath: persisted.configPath }, null, 2));
    return;
  }

  const cliOverrides = buildCliOverrides(flags);
  const ctx = loadConfig({
    configPath: flags.config || null,
    envPath: flags.env || null,
    cliOverrides
  });

  if (cmd === 'serve') {
    const srv = createEinkServer({
      configPath: ctx.configPath,
      envPath: flags.env || null,
      cliOverrides
    });
    await srv.start({ runInitialSync: Boolean(flags['sync-on-start']) });
    const shutdown = async sig => {
      console.log(`[eink-server] received ${sig}, shutting down...`);
      await srv.stop();
      process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    return;
  }

  if (cmd === 'sync') {
    const res = await runPortalSync({ config: ctx.config, secrets: ctx.secrets });
    console.log(JSON.stringify({
      ok: res.ok,
      status: res.status || 'ok',
      reusedSession: Boolean(res.reusedSession),
      classes: res.store.classes.length,
      exams: res.store.exams.length,
      examTerm: res.store.examTerm,
      error: res.error || ''
    }, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === 'render') {
    const view = flags.view ? String(flags.view) : '';
    if (view && view !== 'agenda' && view !== 'weekly') {
      console.error('Unknown --view: expected agenda or weekly');
      process.exit(1);
    }
    const rawWeek = flags.week !== undefined ? String(flags.week) : '0';
    const weekOffset = /^\d{1,2}$/.test(rawWeek) ? Number.parseInt(rawWeek, 10) : -1;
    if (weekOffset < 0 || weekOffset > 11) {
      console.error('Invalid --week: expected 0..11');
      process.exit(1);
    }
    const store = flags.sample ? sampleStore() : loadScheduleStore(ctx.config.dataDir);
    const now = flags.at ? new Date(String(flags.at)) : new Date();
    const frame = await renderFrame({
      store,
      config: ctx.config,
      secrets: ctx.secrets,
      now: Number.isFinite(now.getTime()) ? now : new Date(),
      view,
      weekOffset
    });
    const outPng = path.resolve(String(flags.out || path.join(ctx.config.dataDir, 'preview.png')));
    const outBin = path.resolve(String(flags.bin || path.join(ctx.config.dataDir, 'schedule.bin')));
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    fs.mkdirSync(path.dirname(outBin), { recursive: true });
    fs.writeFileSync(outPng, frame.png);
    fs.writeFileSync(outBin, frame.bin);
    console.log(JSON.stringify({
      ok: true,
      mode: frame.mode,
      etag: frame.etag,
      bytes: frame.bytes,
      blackRatio: frame.blackRatio,
      refreshAfterSec: frame.refreshAfterSec,
      pngPath: outPng,
      binPath: outBin
    }, null, 2));
    return;
  }

  if (cmd === 'config') {
    const sub = rest[0] || 'show';
    if (sub === 'show') {
      console.log(JSON.stringify({ configPath: ctx.configPath, config: ctx.config }, null, 2));
      return;
    }
    if (sub === 'get') {
      const val = getConfigKey(ctx.config, rest[1]);
      if (val === undefined) {
        console.error(`Unknown config key: ${rest[1]}`);
        process.exit(1);
      }
      console.log(typeof val === 'object' ? JSON.stringify(val, null, 2) : String(val));
      return;
    }
    throw new Error(`Unknown config subcommand: ${sub}`);
  }

  if (cmd === 'status') {
    const store = loadScheduleStore(ctx.config.dataDir);
    console.log(JSON.stringify({
      configPath: ctx.configPath,
      dataDir: ctx.config.dataDir,
      syncStatus: store.syncStatus,
      lastSuccessAt: store.lastSuccessAt,
      lastAttemptAt: store.lastAttemptAt,
      lastError: store.lastError,
      classes: store.classes.length,
      exams: store.exams.length,
      examTerm: store.examTerm,
      override: ctx.config.override
    }, null, 2));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch(err => {
  console.error('[tdtu-eink] error:', err?.message || err);
  process.exit(1);
});

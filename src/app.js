import express from 'express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CANONICAL_TIME_ZONE,
  getCurrentWeekMonday,
  getWeekMonday,
  isMonday,
  isWeekNavigable,
  parseIsoDate,
} from './calendar.js';
import { AuthError, createAuthService } from './auth.js';
import { formatBangkokRoomTime } from './date-time.js';
import { LineRequestError } from './line-client.js';
import { createLinkState, getLineUserId, isValidLinkState, removeLineLink, saveLineLink } from './line-link.js';
import { DEFAULT_ROOM_ICON, LEGACY_ROOM_ID, ROOM_ICONS } from './room-contract.js';
import { addRoomMember, createRoom, deleteRoom, getPersonalUpcomingSchedule, getRoom, getRoomSummary, hasRoomMember, listRooms, updateRoomMetadata } from './room-storage.js';
import {
  AdminActionError,
  deleteRunEvent,
  deleteUserWithAudit,
  getEligiblePeriodVoteTotals,
  getWeekState,
  assertVoteBody,
  listUsers,
  proposeRunEvent,
  resetUserVotes,
  resetWeek,
  setRunEventStatus,
  setVote,
  VoteError,
  RunEventError,
  withdrawRunEvent,
} from './domain.js';

const voteBoardScript = readFileSync(new URL('./vote-board.js', import.meta.url), 'utf8');
const calendarScript = readFileSync(new URL('./calendar.js', import.meta.url), 'utf8');
const dateTimeScript = readFileSync(new URL('./date-time.js', import.meta.url), 'utf8');
const runEventsScript = readFileSync(new URL('./run-events.js', import.meta.url), 'utf8');
const roomContractScript = readFileSync(new URL('./room-contract.js', import.meta.url), 'utf8');
const roomListScript = readFileSync(new URL('./room-list.js', import.meta.url), 'utf8');
const profileMenuScript = readFileSync(new URL('./profile-menu.js', import.meta.url), 'utf8');
const pwaContractScript = readFileSync(new URL('./pwa-contract.js', import.meta.url), 'utf8');
const PUBLIC_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url));

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function safeRoomReturn(value, session, database) {
  if (value === '/rooms') return '/rooms';
  if (typeof value !== 'string') return '/rooms';
  const match = /^\/vote\/(00000000-0000-4000-8000-[0-9a-f]{12}|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(value);
  if (!match) return '/rooms';
  const room = getRoom(database, { roomId: match[1] });
  return room && hasRoomMember(database, { roomId: room.id, userId: session.user_id })
    ? `/vote/${room.id}`
    : '/rooms';
}

// Accepts only a room page with an optional date, and returns the link that opens it after sign-in.
function safeLoginReturn(value) {
  const match = typeof value === 'string'
    ? /^(\/vote\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\?date=(\d{4}-\d{2}-\d{2}))?$/.exec(value)
    : null;
  return match ? { roomPath: match[1], search: match[2] ? `?date=${match[2]}` : '' } : null;
}

function page({ title, content, script = '', mainClass = '', scriptSrc = '', showBrandHeader = true }) {
  return `<!doctype html>
<html lang="th">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#172554">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <link rel="manifest" href="/manifest.webmanifest">
    <link rel="icon" href="/icons/run-together-192.png" sizes="192x192" type="image/png">
    <link rel="apple-touch-icon" href="/icons/run-together-192.png">
    <title>${title}</title>
    <style>
      :root { color-scheme: light; font-family: system-ui, sans-serif; }
      @property --beam-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; }
      body { margin: 0; background: #f3f6fa; color: #14213d; }
      .app-brand-header { box-sizing: border-box; max-width: 34rem; margin: 0 auto; padding: .75rem 1rem 0; }
      .app-brand-header--wide { max-width: 90rem; padding-inline: clamp(1rem, 4vw, 3rem); }
      .app-brand { display: block; width: max-content; max-width: 100%; margin: 0; color: #b4235a; font-family: 'Inter', system-ui, -apple-system, sans-serif; font-size: 24px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.2; text-transform: uppercase; white-space: nowrap; }
      @supports (-webkit-background-clip: text) { .app-brand { background-image: linear-gradient(90deg, #f093fb 0%, #f5576c 100%); -webkit-background-clip: text; -webkit-text-fill-color: transparent; } }
      @supports (background-clip: text) { .app-brand { background-image: linear-gradient(90deg, #f093fb 0%, #f5576c 100%); background-clip: text; color: transparent; } }
      main { max-width: 34rem; margin: 0 auto; padding: 2rem 1rem; }
      .vote-page-main { max-width: 90rem; padding-inline: clamp(1rem, 4vw, 3rem); }
      .rooms-page-main { max-width: 84rem; padding-inline: clamp(1rem, 4vw, 3rem); overflow-x: clip; }
      section { background: white; border-radius: 1rem; padding: 1.5rem; box-shadow: 0 0.25rem 1rem #14213d18; }
      .vote-page-main > section { padding: clamp(1rem, 3vw, 2rem); }
      .login-introduction { max-width: 30rem; margin: 0 auto 1.25rem; color: #52606d; font-size: 1.05rem; font-weight: 500; line-height: 1.5; text-align: center; }
      .login-introduction__lead, .login-introduction__sentence { display: block; }
      .login-introduction__lead { color: #14213d; font-weight: 700; }
      .login-introduction__nowrap { white-space: nowrap; }
      label { display: block; margin-top: 1rem; font-weight: 600; }
      input, button { box-sizing: border-box; width: 100%; min-height: 2.75rem; margin-top: .35rem; padding: .55rem .7rem; font: inherit; }
      button { cursor: pointer; background: #1769aa; color: white; border: 0; border-radius: .45rem; font-weight: 700; }
      a { color: #145da0; }
      a.button { display: block; box-sizing: border-box; width: 100%; min-height: 44px; padding: .55rem .7rem; border-radius: .45rem; background: #1769aa; color: white; font-weight: 700; text-align: center; text-decoration: none; }
      a.button[hidden] { display: none; }
      a.button:focus-visible { outline: 3px solid #f5c542; outline-offset: 2px; }
      .message { min-height: 1.5rem; margin-top: 1rem; }
      .rooms-toolbar { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: .5rem 1rem; }
      .rooms-toolbar h1 { min-width: 0; margin: 0; overflow-wrap: anywhere; }
      .profile-menu { position: relative; flex: 0 0 auto; }
      .profile-menu__trigger { display: inline-flex; box-sizing: border-box; width: auto; min-width: 44px; min-height: 44px; align-items: center; justify-content: center; gap: .55rem; margin: 0; padding: .3rem .65rem .3rem .35rem; border: 1px solid #b8c6d6; border-radius: 999px; background: #fff; color: #14213d; }
      .profile-menu__trigger:hover, .profile-menu__action:hover { background: #f1f5f9; }
      .profile-menu__trigger:focus-visible, .profile-menu__action:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .profile-menu__avatar { display: inline-flex; box-sizing: border-box; flex: 0 0 2.25rem; width: 2.25rem; height: 2.25rem; align-items: center; justify-content: center; overflow: hidden; border: 1px solid #145da0; border-radius: 50%; background: #e8f1fa; color: #123d63; font-weight: 800; line-height: 1; }
      .profile-menu__avatar svg { width: 1.25rem; height: 1.25rem; }
      .profile-menu__trigger-name { display: block; max-width: min(14rem, 28vw); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .profile-menu__chevron { display: inline-flex; width: 1.15rem; height: 1.15rem; align-items: center; justify-content: center; }
      .profile-menu__chevron svg { width: 1.15rem; height: 1.15rem; }
      .profile-menu__panel { position: absolute; z-index: 20; top: calc(100% + 10px); right: 0; box-sizing: border-box; width: min(18rem, calc(100vw - 2rem)); max-height: min(32rem, calc(100dvh - 5rem)); overflow: auto; overscroll-behavior: contain; padding: .55rem; border: 1px solid #cbd5e1; border-radius: 14px; background: #fff; color: #14213d; box-shadow: 0 .5rem 1.5rem #14213d30; }
      .profile-menu__panel[hidden], .profile-menu__status-group[hidden] { display: none; }
      .profile-menu__identity { display: grid; grid-template-columns: 2.25rem minmax(0, 1fr); align-items: center; min-width: 0; gap: .7rem; padding: .65rem .7rem .75rem; }
      .profile-menu__identity-copy { display: grid; min-width: 0; gap: .12rem; }
      .profile-menu__identity-label, .profile-menu__identity-role { color: #52606d; font-size: .875rem; }
      .profile-menu__identity-name { min-width: 0; overflow-wrap: anywhere; }
      .profile-menu__separator { height: 1px; margin: .35rem .45rem; background: #d9e2ec; }
      .profile-menu__action { display: flex; box-sizing: border-box; width: 100%; min-width: 0; min-height: 48px; align-items: center; gap: .7rem; margin: 0; padding: .55rem .7rem; border: 0; border-radius: .45rem; background: #fff; color: #14213d; font: inherit; font-weight: 600; text-align: left; text-decoration: none; }
      .profile-menu__action svg { flex: 0 0 1.25rem; width: 1.25rem; height: 1.25rem; }
      .profile-menu__logout { cursor: pointer; }
      .profile-menu__status { max-width: 18rem; margin: .4rem 0 0; padding: .45rem .6rem; border: 1px solid #b91c1c; border-radius: .4rem; background: #fff; color: #7f1d1d; font-size: .9rem; font-weight: 600; }
      .profile-menu__status-detail { max-width: 18rem; margin: .3rem .25rem 0; color: #52606d; font-size: .82rem; line-height: 1.4; }
      .room-page-header { display: flex; align-items: flex-start; justify-content: space-between; gap: .5rem; min-width: 0; }
      .room-page-header__identity { flex: 1 1 auto; min-width: 0; }
      .room-page-header__identity h1 { margin-top: 0; overflow-wrap: anywhere; }
      .room-page-header__actions { display: flex; flex: 0 0 auto; flex-direction: column; align-items: flex-start; gap: .4rem; }
      .room-page-metadata { max-width: 100%; margin: .15rem 0; font-size: .9rem; line-height: 1.25; overflow-wrap: anywhere; }
      .room-page-header a.button { display: inline-flex; flex: 0 0 auto; width: auto; min-width: 44px; min-height: 44px; align-items: center; justify-content: center; gap: .35rem; margin: 0; padding: .45rem .7rem; background: #e8eef5; color: #14213d; white-space: nowrap; }
      .room-page-header a.button:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .room-page-header a.button svg { width: 1.35rem; height: 1.35rem; }
      #back-to-rooms svg { transform: rotate(-90deg); }
      .room-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 13rem), 1fr)); align-items: start; gap: 1rem; margin: 1rem 0 0; padding: 0; list-style: none; }
      .room-card { --room-title-size: clamp(.92rem, 2.07vw, 1.035rem); position: relative; display: grid; grid-template-columns: minmax(0, 1fr) minmax(3rem, max-content); grid-template-areas: "entry summary" "scheduled scheduled" "proposed proposed"; align-content: start; gap: .45rem .35rem; box-sizing: border-box; isolation: isolate; min-width: 0; min-height: 180px; padding: .65rem; border: 5px solid var(--room-color); border-radius: 1rem; background: transparent; color: #14213d; box-shadow: 0 .25rem .9rem #14213d30; }
      .room-card[hidden] { display: none; }
      .room-card.is-scheduled { border-width: 5.5px; box-shadow: inset 0 0 0 1px #dcfce7, 0 .25rem .9rem #14213d30; --border-width: 5.5px; }
      .room-card__entry { grid-area: entry; display: flex; min-width: 0; min-height: 0; flex-direction: column; align-items: flex-start; gap: .12rem; color: #14213d; text-align: left; text-decoration: none; }
      .room-card__entry:focus-visible { outline: 4px solid #145da0; outline-offset: 2px; border-radius: .35rem; }
      .room-card__number { align-self: flex-start; max-width: 100%; color: #14213d; font-size: calc(var(--room-title-size) * 1.2); font-weight: 800; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .room-card__owner { max-width: 100%; font-size: clamp(.78rem, 1.65vw, .92rem); font-weight: 600; overflow-wrap: anywhere; }
      .room-card__identity { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: .3rem; min-width: 0; margin-top: .3rem; }
      .room-card__icon { font-size: clamp(1.3rem, 4.5vw, 1.8rem); line-height: 1; }
      .room-card__title { min-width: 0; max-width: 100%; font-size: var(--room-title-size); font-weight: 800; line-height: 1.15; overflow-wrap: anywhere; }
      .room-card__venue, .room-card__time { max-width: 100%; font-size: clamp(.76rem, 1.6vw, .9rem); line-height: 1.2; overflow-wrap: anywhere; }
      .room-card__summary { grid-area: summary; display: flex; min-width: 0; flex-direction: column; align-items: flex-end; gap: .4rem; text-align: right; }
      .room-card__voter-count { max-width: 100%; font-size: clamp(.72rem, 1.5vw, .86rem); font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
      .room-card__dates { display: grid; grid-area: auto; grid-template-columns: max-content minmax(0, 1fr); align-items: start; gap: .3rem; min-width: 0; margin: 0; padding: .12rem 0; color: #14213d; font-size: clamp(.736rem, 1.725vw, .897rem); line-height: 1.25; }
      .room-card__dates[hidden] { display: none; }
      .room-card__dates--scheduled { grid-area: scheduled; grid-template-columns: minmax(0, 1fr); padding: .28rem .4rem; border-radius: .35rem; background: #fef3c7; color: #3f2d00; font-size: clamp(1rem, 2.4vw, 1.1rem); font-weight: 700; }
      .room-card__dates--proposed { grid-area: proposed; font-size: clamp(.782rem, 1.955vw, .966rem); font-weight: 700; }
      .room-card__dates strong { align-self: start; white-space: nowrap; }
      .room-card__date-values { display: block; min-width: 0; max-height: 2.75rem; overflow-x: hidden; overflow-y: auto; overflow-wrap: anywhere; scrollbar-width: thin; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
      .room-card__date-value { display: inline; font-style: normal; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .room-card__date-value:not(:last-child)::after { content: ", "; white-space: pre; }
      .room-card__date-value.is-proposed-date-glowing { color: #6b21a8; text-shadow: 0 0 2px #c084fc, 0 0 5px #a855f7; }
      .room-card__date-value.is-proposed-glow-running { animation: proposed-date-glow 2.8s ease-in-out infinite; animation-delay: var(--proposed-glow-delay, 0ms); }
      @keyframes proposed-date-glow { 0%, 100% { text-shadow: 0 0 2px #c084fc, 0 0 5px #a855f7; } 50% { text-shadow: 0 0 3px #d8b4fe, 0 0 8px #a855f7, 0 0 13px #7e22ce; } }
      .room-card__actions { display: flex; width: auto; flex-direction: column; justify-content: flex-start; gap: .4rem; }
      .room-card__edit { display: inline-flex; width: auto; min-width: 44px; min-height: 44px; align-items: center; justify-content: center; margin: 0; padding: .35rem .55rem; border: 2px solid #14213d; background: #fff; color: #14213d; }
      .room-card__edit[hidden] { display: none; }
      .room-card__edit:focus-visible, .room-icon-picker select:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .room-card__delete { display: inline-flex; width: auto; min-width: 44px; min-height: 44px; align-items: center; justify-content: center; margin: 0; padding: .35rem; border: 2px solid #991b1b; background: #fff; color: #991b1b; }
      .room-card__delete[hidden] { display: none; }
      .room-card__delete:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .room-card__delete svg { width: 1.25rem; height: 1.25rem; }
      .room-icon-picker { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem .6rem; margin: .75rem 0; padding: .65rem; border: 1px solid #94a3b8; border-radius: .5rem; }
      .room-icon-picker__label { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; margin: 0; }
      .room-icon-picker__select { box-sizing: border-box; min-width: min(100%, 12rem); min-height: 44px; padding: .45rem .65rem; border: 1px solid #52606d; border-radius: .4rem; background: #fff; color: #14213d; font: inherit; }
      .create-room-time-picker { display: grid; min-width: 0; gap: .4rem; margin: .75rem 0; padding: .65rem; border: 1px solid #94a3b8; border-radius: .5rem; }
      .create-room-time-picker__segments { display: grid; grid-template-columns: repeat(3, minmax(44px, 1fr)); gap: .15rem .3rem; min-width: 0; }
      .create-room-time-picker__segments label { display: block; min-width: 0; margin: 0; font-size: 1rem; }
      .create-room-time-picker__segments select { box-sizing: border-box; width: 100%; min-width: 0; min-height: 44px; margin: 0; padding: .4rem .3rem; border: 1px solid #52606d; border-radius: .4rem; background: #fff; color: #14213d; font: inherit; }
      .create-room-time-picker__segments select:focus-visible, #create-room-time-clear:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      #create-room-time-clear { width: auto; max-width: 100%; min-width: 44px; min-height: 44px; margin: 0; padding-inline: .8rem; white-space: normal; overflow-wrap: anywhere; }
      #create-room-time-error { margin: 0; font-size: .9rem; line-height: 1.35; }
      #create-room-time-error { color: #7f1d1d; font-weight: 700; }
      #room-filters { display: inline-block; vertical-align: middle; margin: .85rem 0 0 .35rem; padding: 0; border: 0; }
      .filter-collapsible { padding: .25rem; border: 1px solid #94a3b8; border-radius: .4rem; }
      .filter-collapsible summary { display: flex; min-height: 44px; align-items: center; gap: .4rem; padding: 0 .25rem; cursor: pointer; font-weight: 700; list-style: none; }
      .filter-collapsible summary::-webkit-details-marker { display: none; }
      .filter-collapsible summary::marker { content: ""; }
      .filter-collapsible__icon { flex: 0 0 1rem; width: 1rem; height: 1rem; transform: rotate(0deg); }
      .filter-collapsible[open] .filter-collapsible__icon { transform: rotate(180deg); }
      @media (prefers-reduced-motion: no-preference) { .filter-collapsible__icon { transition: transform .18s ease; } }
      .filter-collapsible summary:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .filter-content { display: flex; flex-wrap: wrap; gap: .5rem; }
      #room-filters .room-filter { display: inline-flex; flex: 0 1 auto; min-width: 0; min-height: 44px; align-items: center; gap: .45rem; margin: 0; padding: .15rem .25rem; cursor: pointer; }
      .room-filter input { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      .room-filter__switch { position: relative; flex: 0 0 2.8rem; width: 2.8rem; height: 1.55rem; box-sizing: border-box; border: 2px solid #52606d; border-radius: 999px; background: #e2e8f0; }
      .room-filter__switch::after { position: absolute; top: 2px; left: 2px; width: 1.15rem; height: 1.15rem; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px #14213d66; content: ""; }
      .room-filter input:checked + .room-filter__switch { border-color: #14532d; background: #166534; }
      .room-filter input:checked + .room-filter__switch::after { transform: translateX(1.2rem); }
      .room-filter input:focus-visible + .room-filter__switch { outline: 3px solid #145da0; outline-offset: 2px; }
      #create-room-navigation { width: auto; min-width: 44px; min-height: 44px; margin: .85rem 0 0; padding-inline: 1rem; border: 1px solid #52606d; background: #e8eef5; color: #14213d; vertical-align: middle; }
      #create-room-navigation:hover { background: #dbe5ef; }
      #create-room-navigation:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .your-upcoming-schedule { margin: .85rem 0 0; padding: .8rem; border: 1px solid #cbd5e1; border-radius: .7rem; background: #f8fafc; box-shadow: none; }
      .your-upcoming-schedule h2 { margin: 0 0 .45rem; font-size: 1.05rem; }
      .upcoming-schedule__rows { display: grid; grid-template-columns: minmax(0, 1fr); gap: .35rem; margin: 0; padding: 0; list-style: none; }
      .upcoming-schedule__rows > li { min-width: 0; }
      .upcoming-schedule__row { display: grid; box-sizing: border-box; width: 100%; min-width: 0; min-height: 44px; grid-template-columns: minmax(60px, max-content) minmax(0, 1fr); grid-template-areas: "date details" "voters voters"; align-items: start; gap: .5rem .75rem; padding: .5rem .65rem; border: 1px solid #94a3b8; border-radius: .45rem; background: #fff; color: #14213d; text-decoration: none; }
      .upcoming-schedule__row:hover { background: #f1f5f9; }
      .upcoming-schedule__row:focus-visible { outline: 3px solid #145da0; outline-offset: 2px; }
      .upcoming-schedule__details { grid-area: details; display: flex; min-width: 0; flex-direction: column; gap: .15rem; }
      .upcoming-schedule__room-number { font-weight: 800; overflow-wrap: anywhere; }
      .upcoming-schedule__title { min-width: 0; overflow-wrap: anywhere; }
      .upcoming-schedule__date-box { grid-area: date; display: flex; box-sizing: border-box; width: 60px; min-width: 60px; min-height: 60px; align-items: center; justify-content: center; padding: 8px 6px; border-radius: 8px; background: #D3D66B; color: #14213d; text-align: center; font-size: 12px; font-variant-numeric: tabular-nums; font-weight: 700; line-height: 1.2; }
      .upcoming-schedule__date { display: flex; flex-direction: column; align-items: center; gap: .08rem; white-space: nowrap; }
      .upcoming-schedule__day-month { font-weight: 800; }
      .upcoming-schedule__time { font-weight: 700; }
      .upcoming-schedule__row > .upcoming-schedule__voters { position: relative; display: block; grid-area: voters; width: 100%; min-width: 0; max-width: 100%; min-height: 1.3rem; overflow: clip; contain: paint; }
      .upcoming-schedule__voters .vote-card__names-track { position: absolute; top: 0; left: 0; height: 100%; max-width: max-content; align-items: center; }
      .upcoming-schedule__voters .vote-card__voter-name.is-current-user { border-radius: .15rem; background: #ffff00; color: #111827; }
      #rooms-no-matches { margin: 1rem 0; }
      .room-edit-dialog { width: min(32rem, calc(100vw - 2rem)); }
      .room-edit-dialog input[name="title"], .room-edit-dialog input[name="venue"], .room-edit-dialog input[name="time"] { width: 100%; }
      .room-edit-dialog .dialog-actions { grid-template-columns: 1fr 1fr; }
      .room-edit-dialog .dialog-actions button { margin: 0; }
      .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      .actions { display: grid; gap: .75rem; margin-top: 1rem; }
      .admin-action { background: #1769aa; }
      .admin-user { margin-top: 1rem; padding-top: 1rem; border-top: 1px solid #d9e2ec; }
      .admin-user-heading { display: flex; align-items: center; gap: .5rem; }
      .admin-user-heading h2 { flex: 1 1 auto; margin: 0; }
      .admin-user-metadata { display: flex; flex-wrap: wrap; gap: .35rem .75rem; min-width: 0; margin: 1rem 0 0; }
      .admin-user-metadata-item { display: flex; flex: 1 1 12rem; gap: .3rem; min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
      .admin-user-metadata-item dt { flex: 0 1 auto; font-weight: 600; }
      .admin-user-metadata-item dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
      .admin-reset-toggle { display: flex; align-items: center; gap: .5rem; }
      .admin-reset-toggle input { width: 1.25rem; min-width: 1.25rem; min-height: 1.25rem; margin: 0; }
      .delete-user { display: inline-flex; width: 44px; min-width: 44px; min-height: 44px; align-items: center; justify-content: center; margin: 0; padding: .55rem; }
      .delete-user svg { width: 1.35rem; height: 1.35rem; }
      dialog { max-width: min(30rem, calc(100vw - 2rem)); border: 0; border-radius: .75rem; box-shadow: 0 .5rem 2rem #14213d44; color: #14213d; }
      dialog::backdrop { background: #14213d88; }
      .dialog-actions { display: grid; gap: .5rem; }
      .dialog-close { background: transparent; color: #145da0; }
      .week-navigation { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .4rem; }
      .week-navigation button { min-width: 0; padding-inline: .25rem; font-size: clamp(.65rem, 2.6vw, 1rem); line-height: 1.2; overflow-wrap: anywhere; }
      .secondary { background: #52606d; }
      .vote-board { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); align-items: stretch; gap: .35rem; list-style: none; margin: 1rem 0; padding: 0; }
      .vote-timeline { max-height: 180px; margin: .35rem 0 .55rem; padding: .45rem .5rem; border: 1px solid #d9e2ec; box-shadow: none; }
      .vote-timeline > h2 { margin: .1rem 0 .2rem; font-size: .95rem; }
      .vote-timeline__range { margin: 0 0 .25rem; color: #334155; font-size: .68rem; line-height: 1.2; }
      .vote-timeline__days { display: grid; align-items: end; gap: 1px; width: 100%; margin: .15rem 0 0; padding: 0; list-style: none; }
      .vote-timeline__day { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(30px, max-content) 52px 32px; min-width: 0; text-align: center; }
      .vote-timeline__count { justify-self: center; width: max-content; color: #14213d; font-size: clamp(.62rem, 2.8vw, .72rem); line-height: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .vote-timeline__day:nth-child(even) .vote-timeline__count { transform: translateY(15px); }
      .vote-timeline__track { position: relative; display: flex; min-width: 0; align-items: flex-end; justify-content: center; border-bottom: 1px solid #52606d; }
      .vote-timeline__bar { display: block; width: min(100%, .8rem); min-height: 0; border-radius: .15rem .15rem 0 0; background: #0b3d2e; }
      .vote-timeline__bar.is-top-ranked { border: 1px dashed #4c1d95; border-bottom: 0; background: #6b21a8; }
      .vote-timeline__bar.is-scheduled { background: #f5c542; }
      .vote-timeline__top-cue { position: absolute; top: 0; left: 50%; z-index: 1; color: #fff; font-size: .62rem; line-height: 1; transform: translateX(-50%); }
      .vote-timeline__date { display: flex; flex-direction: column; align-items: center; min-width: 0; width: 100%; box-sizing: border-box; overflow: hidden; color: #14213d; font-size: clamp(.54rem, 2.75vw, .62rem); line-height: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .vote-timeline__count.is-zero { visibility: hidden; }
      .vote-timeline__date.is-scheduled { position: relative; border-radius: .25rem; outline: 1px solid #15803d; background: #dcfce7; color: #14532d; font-weight: 700; }
      :is(.vote-timeline__date.is-scheduled, .vote-timeline__bar.is-scheduled, .vote-card.is-scheduled, .room-card.is-scheduled, .run-event-banner--scheduled) { --beam-speed: 1.4s; --beam-length: 50%; --border-width: 5px; --glow-blur: 24px; --beam-color: #22c55e; }
      :is(.vote-timeline__date.is-scheduled, .vote-timeline__bar.is-scheduled, .vote-card.is-scheduled, .room-card.is-scheduled, .run-event-banner--scheduled).is-beam-running { position: relative; isolation: isolate; }
      :is(.vote-timeline__date.is-scheduled, .vote-timeline__bar.is-scheduled, .vote-card.is-scheduled, .room-card.is-scheduled, .run-event-banner--scheduled).is-beam-running::before { content: ""; position: absolute; z-index: 0; inset: 0; box-sizing: border-box; padding: var(--border-width); border-radius: inherit; background: conic-gradient(from var(--beam-angle), transparent 0 25%, var(--beam-color) 38%, #f0fdf4 var(--beam-length), var(--beam-color) 62%, transparent 75% 100%); -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; filter: drop-shadow(0 0 var(--glow-blur) var(--beam-color)); clip-path: inset(0); pointer-events: none; animation: scheduled-border-beam var(--beam-speed) linear infinite; animation-delay: var(--beam-delay, 0ms); }
      :is(.vote-timeline__date, .vote-timeline__bar, .vote-card, .room-card, .run-event-banner).is-beam-running > * { position: relative; z-index: 1; }

      .room-card.is-scheduled { --border-width: 5.5px; }
      @keyframes scheduled-border-beam { to { --beam-angle: 360deg; } }
      .vote-timeline__month { font-size: .42rem; line-height: 8px; }
      .vote-day { display: flex; min-width: 0; }
      .vote-card { display: flex; flex: 1 1 auto; flex-direction: column; align-items: stretch; gap: .4rem; width: 100%; min-width: 0; min-height: 8rem; height: 100%; margin: 0; padding: .55rem .3rem; border: .2rem solid transparent; border-radius: .6rem; background: var(--day-bg); color: var(--day-fg); font-size: clamp(.68rem, 1.45vw, .95rem); text-align: center; overflow: hidden; }
      .vote-day { position: relative; }
      .vote-card:hover, .vote-card:focus-visible, .vote-card.is-selected { border-color: #f5c542; }
      .vote-card.is-scheduled:not(:hover):not(:focus-visible):not(.is-selected) { border-color: #15803d; box-shadow: inset 0 0 0 1px #dcfce7; }
      .vote-card.is-scheduled:hover, .vote-card.is-scheduled:focus-visible, .vote-card.is-scheduled.is-selected { border-color: #f5c542; box-shadow: inset 0 0 0 1px #15803d; }
      .vote-card:focus-visible { outline: .2rem solid #14213d; outline-offset: .15rem; }
      .vote-card.is-deep-link-target, .vote-day.is-deep-link-target .vote-card { outline: .2rem solid #14213d; outline-offset: .15rem; }
      .vote-card { position: relative; touch-action: pan-y; transition: transform .12s ease-out; }
      .vote-card[data-swipe-action="withdraw"] { border-color: #b91c1c; }
      .vote-card__swipe-cue { position: absolute; inset: auto .25rem .2rem; padding: .15rem .25rem; border-radius: .25rem; background: #14213d; color: #fff; font-size: .75rem; font-weight: 700; }
      .vote-card__swipe-cue[data-destructive="true"] { background: #991b1b; }
      .vote-card__swipe-cue:empty { display: none; }
      .run-event-list { display: grid; gap: .45rem; margin: .35rem 0 .55rem; padding: 0; list-style: none; }
      .run-event-list:empty { display: none; }
      .run-event-banner { position: relative; min-width: 0; padding: .55rem .7rem; border: 2px solid; border-radius: .65rem; overflow-wrap: anywhere; touch-action: pan-y; transition: transform .12s ease-out; }
      .run-event-banner--proposed { border-color: #c2410c; background: #fff7ed; color: #7c2d12; }
      .run-event-banner--scheduled { border-color: #15803d; background: #f0fdf4; color: #14532d; }
      .run-event-banner[data-swipe-action="delete"] { border-color: #b91c1c; background: #fef2f2; }
      .run-event-banner__summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: .2rem .6rem; min-width: 0; font-weight: 700; }
      .run-event-banner__date, .run-event-banner__status, .run-event-banner__count { min-width: 0; overflow-wrap: anywhere; }
      .run-event-banner__status { padding: .05rem .35rem; border-radius: .25rem; background: #ffedd5; color: #7c2d12; }
      .run-event-banner--scheduled .run-event-banner__status { background: #dcfce7; color: #14532d; }
      .run-event-banner__voters { display: flex; flex-wrap: wrap; gap: .05rem .3rem; min-width: 0; margin-top: .2rem; overflow-wrap: anywhere; }
      .run-event-banner__voter { min-width: 0; overflow-wrap: anywhere; }
      .run-event-actions { display: flex; flex-wrap: wrap; gap: .4rem; margin-top: .35rem; }
      .run-event-actions button { width: auto; min-width: 7rem; min-height: 2.75rem; margin: 0; }
      .run-event-actions .run-event-delete { background: #991b1b; }
      .run-event-banner__swipe-cue { display: block; min-height: 1.3rem; margin-top: .2rem; font-weight: 700; }
      .run-event-banner__swipe-cue[data-destructive="true"] { color: #991b1b; }
      .run-event-banner__swipe-cue:empty { display: none; }
      .run-event-day-action { position: absolute; z-index: 2; top: 50%; right: .15rem; width: 1px; height: 1px; min-height: 1px; margin: 0; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
      .run-event-day-action:focus-visible { width: auto; height: auto; min-height: 2.75rem; padding: .3rem .45rem; clip-path: none; }
      @media (prefers-reduced-motion: reduce) { .vote-card, .run-event-banner { transition: none; } .is-beam-running::before { animation: none !important; } }
      .vote-card.is-read-only, .vote-card.is-read-only:hover { --day-bg: #68717a !important; --day-fg: #d9dde1 !important; filter: grayscale(1); opacity: .62; cursor: not-allowed; border-color: transparent; }
      .vote-card.is-read-only.is-scheduled, .vote-card.is-read-only.is-scheduled:hover { border-color: #15803d; }
      .vote-card:disabled { cursor: not-allowed; }
      .vote-card__header { display: flex; justify-content: space-between; align-items: flex-start; gap: .25rem; min-width: 0; font-weight: 700; }
      .vote-card__weekday, .vote-card__date { overflow-wrap: anywhere; }
      .vote-card__weekday--full { font-size: 1.35rem; line-height: 1.1; }
      .vote-card__weekday--compact, .vote-card__date--compact { display: none; }
      .vote-card__date { font-variant-numeric: tabular-nums; }
      .vote-card__count { display: inline-flex; align-items: center; justify-content: center; align-self: center; width: 3.35rem; height: 3.35rem; margin: auto 0; border-radius: 50%; font-size: clamp(1.15rem, 6vw, 2.1rem); line-height: 1; font-variant-numeric: tabular-nums; }
      .vote-card__count--selected { background: #fff; color: #0b3d2e; box-shadow: 0 0 0 .16rem #fff; }
      .vote-card__names { display: flex; min-width: 0; min-height: 1.3rem; align-items: center; overflow: hidden; text-align: left; }
      .vote-card__names-empty { display: block; width: 100%; text-align: center; }
      .vote-card__names-track { display: inline-flex; max-width: max-content; white-space: nowrap; animation: voter-name-loop var(--vote-marquee-duration, 0s) linear infinite; }
      .vote-card__names-copy { display: inline-flex; flex: 0 0 auto; }
      .vote-card__names-track span { flex: 0 0 auto; }
      .vote-page-identity { display: flex; flex-wrap: wrap; align-items: center; gap: .3rem .75rem; margin: .2rem 0 .65rem; font-size: 1rem; }
      .vote-page-identity #week-heading { font-weight: 700; }
      .vote-card.is-touch-paused .vote-card__names-track, .vote-card:hover .vote-card__names-track, .vote-card:focus-within .vote-card__names-track { animation-play-state: paused; }
      @keyframes voter-name-loop { from { transform: translateX(var(--vote-marquee-start, 100%)); } to { transform: translateX(var(--vote-marquee-end, -100%)); } }
      @media (prefers-reduced-motion: reduce) { .vote-card__names-track { animation: none; display: block; white-space: normal; overflow-wrap: anywhere; } .vote-card__names-copy--canonical { display: block; } .upcoming-schedule__voters .vote-card__names-track { position: static; height: auto; max-width: 100%; } }
      @media (max-width: 44rem) {
        .profile-menu__trigger { width: 44px; height: 44px; padding: .2rem; }
        .profile-menu__trigger-name, .profile-menu__chevron { display: none; }
        .vote-page-main { padding-inline: .75rem; }
        .rooms-page-main { padding-inline: .65rem; }
        .room-cards { gap: .65rem; }
        .vote-page-main > section { padding: .55rem .75rem; }
        .vote-page-main h1 { margin: .2rem 0; font-size: 1.35rem; }
        .vote-page-main h2 { margin: .35rem 0; font-size: 1rem; }
        .vote-page-main .vote-timeline > h2 { margin: .1rem 0 .2rem; font-size: .95rem; }
        .vote-page-main > section > p { margin: .25rem 0; }
        .vote-board { grid-template-columns: minmax(0, 1fr); width: 100%; gap: .15rem; margin-block: .35rem; }
        .vote-day { width: 100%; }
        .vote-card { min-height: 2.75rem; height: 2.75rem; flex-direction: row; align-items: center; gap: .5rem; padding: .2rem .55rem; font-size: 1rem; }
        .vote-card__weekday--full, .vote-card__date--full { display: none; }
        .vote-card__weekday--compact, .vote-card__date--compact { display: block; }
        .vote-card__weekday--compact { font-size: 1.25rem; line-height: 1.1; white-space: nowrap; text-transform: uppercase; letter-spacing: .03em; }
        .vote-card__date--compact { font-size: 1rem; line-height: 1; }
        .vote-card__date--compact span { display: block; }
        .vote-card__header { flex: 0 0 4.75rem; align-items: center; }
        .vote-card__date--compact { font-size: .8rem; }
        .vote-card__count { flex: 0 0 2.35rem; width: 2.35rem; height: 2.35rem; min-width: 2.35rem; margin: 0; font-size: 1.4rem; }
        .vote-card__names { flex: 1 1 auto; min-height: 1.2rem; }
        .week-navigation { margin-top: .25rem; gap: .25rem; }
        .week-navigation button { min-height: 2.35rem; margin-top: 0; }
        .run-event-banner { padding: .45rem .55rem; }
        .run-event-actions button { flex: 1 1 8rem; }
      }
      @media (max-width: 380px) { .vote-page-main { padding-inline: .5rem; } .vote-page-main > section { padding-inline: .5rem; } }
      @media (max-width: 11rem) {
        .rooms-page-main { padding-inline: .1rem; }
        .rooms-page-main > #rooms-content, #rooms-content > section[aria-labelledby="create-room-heading"] { padding: .125rem; }
        .create-room-time-picker { padding: .1rem; }
        .create-room-time-picker__segments { gap: .1rem; }
      }
    </style>
    <script defer src="/pwa-client.js?v=issue-9-pwa-2"></script>
  </head>
  <body>${showBrandHeader ? `<header class="app-brand-header${mainClass === 'vote-page-main' ? ' app-brand-header--wide' : ''}"><span class="app-brand">VOTE&RUN!</span></header>` : ''}<main${mainClass ? ` class="${mainClass}"` : ''}>${content}</main>${scriptSrc ? `<script src="${scriptSrc}"></script>` : ''}${script ? `<script type="module">${script}</script>` : ''}</body>
</html>`;
}

function requestedWeek(value, now) {
  try {
    parseIsoDate(value);
  } catch (error) {
    throw new AuthError(400, 'INVALID_WEEK_DATE', 'สัปดาห์ไม่ถูกต้อง / The requested week date is invalid.', { cause: error });
  }
  if (!isMonday(value)) {
    throw new AuthError(400, 'WEEK_NOT_MONDAY', 'ต้องระบุวันจันทร์ / The requested date must be a Monday.');
  }
  if (!isWeekNavigable(value, now)) {
    throw new AuthError(400, 'WEEK_TOO_FAR', 'สัปดาห์นี้ยังไม่พร้อมให้ดู / This week is not available yet.');
  }
  return value;
}

function requestedRoomNavigation(value, now) {
  const fallback = { initialWeekMonday: getCurrentWeekMonday(now), targetDate: null };
  if (typeof value !== 'string') return fallback;
  try {
    parseIsoDate(value);
    const monday = getWeekMonday(value);
    requestedWeek(monday, now);
    return { initialWeekMonday: monday, targetDate: value };
  } catch {
    return fallback;
  }
}

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function adminActionBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).length !== 2 || body.confirmation !== true
    || typeof body.requestId !== 'string' || !CANONICAL_UUID.test(body.requestId)) {
    throw new AdminActionError(400, 'INVALID_ADMIN_ACTION_REQUEST', 'ข้อมูลการกระทำไม่ถูกต้อง / The administrator action request is invalid.');
  }
  return body;
}

function runEventActionBody(body, { proposal = false, status = false } = {}) {
  const keys = proposal ? ['requestId'] : status
    ? ['eventId', 'requestId', 'revision', 'status']
    : ['eventId', 'requestId', 'revision'];
  if (body === null || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).length !== keys.length || !keys.every((key) => Object.hasOwn(body, key))
    || typeof body.requestId !== 'string' || !CANONICAL_UUID.test(body.requestId)) {
    throw new RunEventError(400, 'INVALID_RUN_EVENT_REQUEST', 'คำขอกิจกรรมไม่ถูกต้อง / The event request is invalid.');
  }
  if (!proposal && (!Number.isSafeInteger(body.eventId) || body.eventId < 1
    || !Number.isSafeInteger(body.revision) || body.revision < 1)) {
    throw new RunEventError(400, 'INVALID_RUN_EVENT_REQUEST', 'คำขอกิจกรรมไม่ถูกต้อง / The event request is invalid.');
  }
  if (status && body.status !== 'proposed' && body.status !== 'scheduled') {
    throw new RunEventError(400, 'INVALID_RUN_EVENT_REQUEST', 'คำขอกิจกรรมไม่ถูกต้อง / The event request is invalid.');
  }
  return body;
}

const loginPage = (destination = '/rooms') => page({
  title: 'Run Together | เข้าสู่ระบบ',
  content: `<section>
    <h1 id="login-introduction" class="login-introduction"><strong class="login-introduction__lead">Vote for the days you can run.</strong>
      <span class="login-introduction__sentence">See when others are free, then suggest a day to <span class="login-introduction__nowrap">your group.</span></span>
      <span class="login-introduction__sentence">This App make planning your next run easier.</span>
    </h1>
    <p>เข้าสู่ระบบ / Sign in</p>
    <form id="login-form">
      <label>ชื่อ / Name <input name="name" autocomplete="username" required maxlength="40"></label>
      <label>PIN 4 หลัก / 4-digit PIN <input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="current-password" required></label>
      <button>เข้าสู่ระบบ / Sign in</button>
    </form>
    <p id="message" class="message" role="status"></p>
    <a href="/register">สมัครสมาชิก / Register</a>
  </section>`,
  script: `document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: form.get('name'), pin: form.get('pin') }) });
      const result = await response.json();
      if (response.ok) location.href = '${destination}';
      else document.querySelector('#message').textContent = result.message;
    } catch {
      document.querySelector('#message').textContent = 'Offline / ออฟไลน์ — sign-in is unavailable until reconnecting. / เข้าสู่ระบบไม่ได้จนกว่าจะเชื่อมต่ออีกครั้ง';
    }
  });`,
});

const registerPage = () => page({
  title: 'Run Together | สมัครสมาชิก',
  content: `<section>
    <h1>Run Together</h1>
    <p>สมัครสมาชิก / Register</p>
    <form id="register-form">
      <label>ชื่อ / Name <input name="name" autocomplete="username" required maxlength="40"></label>
      <label>PIN 4 หลัก / 4-digit PIN <input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
      <label>ยืนยัน PIN / Confirm PIN <input name="pinConfirmation" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
      <button>สมัครและเข้าสู่ระบบ / Register and sign in</button>
    </form>
    <p id="message" class="message" role="status"></p>
    <a href="/">เข้าสู่ระบบ / Sign in</a>
  </section>`,
  script: `document.querySelector('#register-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: form.get('name'), pin: form.get('pin'), pinConfirmation: form.get('pinConfirmation') }) });
      const result = await response.json();
      if (response.ok) location.href = '/rooms';
      else document.querySelector('#message').textContent = result.message;
    } catch {
      document.querySelector('#message').textContent = 'Offline / ออฟไลน์ — registration is unavailable until reconnecting. / สมัครสมาชิกไม่ได้จนกว่าจะเชื่อมต่ออีกครั้ง';
    }
  });`,
});

const roomListPage = () => page({
  title: 'Run Together | Rooms',
  mainClass: 'rooms-page-main',
  showBrandHeader: false,
  scriptSrc: '/socket.io/socket.io.js',
  content: `<section id="rooms-content" hidden aria-labelledby="rooms-heading">
    <header class="rooms-toolbar">
      <h1 id="rooms-heading" class="app-brand">VOTE&RUN!</h1>
      <div id="rooms-profile-menu" data-return-to="/rooms"></div>
    </header>
    <section id="upcoming-schedule" class="your-upcoming-schedule" aria-labelledby="upcoming-schedule-heading" hidden>
      <h2 id="upcoming-schedule-heading">Your upcoming schedule</h2>
      <ul id="upcoming-schedule-rows" class="upcoming-schedule__rows"></ul>
    </section>
    <button id="create-room-navigation" type="button" class="secondary">to create room</button>
    <fieldset id="room-filters" aria-label="Filter rooms / กรองห้อง">
      <details class="filter-collapsible">
        <summary>Filter rooms<svg class="filter-collapsible__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg></summary>
        <div class="filter-content">
          <label class="room-filter"><input id="filter-my-voted" type="checkbox" role="switch"><span class="room-filter__switch" aria-hidden="true"></span><span>My voted</span></label>
          <label class="room-filter"><input id="filter-my-created" type="checkbox" role="switch"><span class="room-filter__switch" aria-hidden="true"></span><span>My created room</span></label>
          <label class="room-filter"><input id="filter-scheduled" type="checkbox" role="switch"><span class="room-filter__switch" aria-hidden="true"></span><span>Scheduled</span></label>
          <label class="room-filter"><input id="filter-proposed" type="checkbox" role="switch"><span class="room-filter__switch" aria-hidden="true"></span><span>Proposed</span></label>
        </div>
      </details>
    </fieldset>
    <div id="room-cards" class="room-cards" role="list" aria-label="Rooms"></div>
    <p id="rooms-empty" hidden>No rooms yet. Create a room to get started. / ยังไม่มีห้อง กรุณาสร้างห้องใหม่</p>
    <p id="rooms-no-matches" hidden>No rooms match these filters. / ไม่มีห้องที่ตรงกับตัวกรอง</p>
    <section aria-labelledby="create-room-heading">
      <h2 id="create-room-heading">Create a room / สร้างห้อง</h2>
      <form id="create-room-form">
        <label for="create-room-title">Room title / ชื่อห้อง</label>
        <input id="create-room-title" name="title" type="text" required maxlength="60" autocomplete="off" aria-describedby="rooms-message">
        <label for="create-room-venue">Venue / สถานที่ (optional)</label>
        <input id="create-room-venue" name="venue" type="text" maxlength="60" autocomplete="off">
        <fieldset id="create-room-time-picker" class="create-room-time-picker" aria-describedby="create-room-time-error rooms-message">
          <legend>Time / เวลา (optional)</legend>
          <div class="create-room-time-picker__segments">
            <label for="create-room-time-hour"><span class="visually-hidden">Hour</span><select id="create-room-time-hour" aria-label="Hour"><option value="">—</option></select></label>
            <label for="create-room-time-minute"><span class="visually-hidden">Minute</span><select id="create-room-time-minute" aria-label="Minute"><option value="">—</option></select></label>
            <label for="create-room-time-period"><span class="visually-hidden">AM/PM</span><select id="create-room-time-period" aria-label="AM or PM"><option value="">—</option></select></label>
          </div>
          <button id="create-room-time-clear" type="button" class="secondary" disabled>Clear time / ล้างเวลา</button>
          <input id="create-room-time" name="time" type="hidden" value="">
          <p id="create-room-time-error" class="message" role="alert" hidden></p>
        </fieldset>
        <fieldset class="room-icon-picker" id="create-icon-picker"></fieldset>
        <button type="submit">Create room / สร้างห้อง</button>
      </form>
      <p id="rooms-message" class="message" role="status" aria-live="polite"></p>
    </section>
  </section>`,
  script: `import { startRoomListPage } from '/room-list.js?v=issue-61-line-reminders-1'; startRoomListPage();`,
});

const changePinPage = (returnTo = '/rooms') => page({
  title: 'Run Together | เปลี่ยน PIN / Change PIN',
  content: `<section id="protected-content" hidden>
    <h1>เปลี่ยน PIN / Change PIN</h1>
    <p>เปลี่ยน PIN สำหรับบัญชีปัจจุบัน / Change the PIN for your current account.</p>
    <form id="pin-form">
      <label>PIN ปัจจุบัน / Current PIN <input name="currentPin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="current-password" required></label>
      <label>PIN ใหม่ / New PIN <input name="newPin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
      <label>ยืนยัน PIN ใหม่ / Confirm new PIN <input name="newPinConfirmation" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
      <button>Change PIN</button>
    </form>
    <p id="message" class="message" role="status"></p>
    <a id="return-to-vote" href="${escapeHtml(returnTo)}">กลับไปหน้าโหวต / Return to room</a>
  </section>`,
  script: `
    const protectedContent = document.querySelector('#protected-content');
    const pinForm = document.querySelector('#pin-form');
    const message = document.querySelector('#message');
    let csrfToken = '';
    let sessionCheck = 0;
    function guardProtectedContent() {
      protectedContent.hidden = true;
      csrfToken = '';
      pinForm.reset();
      message.textContent = '';
    }
    function redirectToLogin() {
      guardProtectedContent();
      location.replace('/');
    }
    async function loadSession() {
      const currentCheck = ++sessionCheck;
      guardProtectedContent();
      try {
        const response = await fetch('/api/session', { cache: 'no-store' });
        if (currentCheck !== sessionCheck) return;
        if (!response.ok) { redirectToLogin(); return; }
        const session = await response.json();
        if (currentCheck !== sessionCheck) return;
        csrfToken = session.csrfToken;
        protectedContent.hidden = false;
      } catch {
        if (currentCheck === sessionCheck) redirectToLogin();
      }
    }
    pinForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      message.textContent = '';
      const form = new FormData(event.currentTarget);
      try {
        const response = await fetch('/api/account/pin', {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
          body: JSON.stringify(Object.fromEntries(form)),
        });
        if (response.status === 401) { redirectToLogin(); return; }
        const result = response.status === 204
          ? { message: 'เปลี่ยน PIN สำเร็จ / PIN changed successfully.' }
          : await response.json();
        message.textContent = result.message;
        if (response.ok) pinForm.reset();
      } catch {
        message.textContent = 'เปลี่ยน PIN ไม่สำเร็จ / Could not change PIN.';
      }
    });
    window.addEventListener('pageshow', loadSession);
    loadSession();
  `,
});

const linePage = (returnTo = '/rooms') => page({
  title: 'Run Together | LINE reminders',
  content: `<section>
    <h1>LINE reminders</h1>
    <p>Get a LINE message at 9:00AM the day before a run in any room where you have a current vote.</p>
    <p id="line-status" role="status">Checking your LINE connection…</p>
    <p id="line-hint" hidden>You can unlink LINE on this page at any time.</p>
    <button id="line-connect" type="button" hidden>Connect LINE</button>
    <button id="line-unlink" type="button" class="secondary" hidden>Unlink LINE</button>
    <p id="message" class="message" role="alert"></p>
    <a id="line-return" href="${escapeHtml(returnTo)}">Back</a>
  </section>`,
  script: `
    const status = document.querySelector('#line-status');
    const hint = document.querySelector('#line-hint');
    const connect = document.querySelector('#line-connect');
    const unlink = document.querySelector('#line-unlink');
    const message = document.querySelector('#message');
    const results = {
      cancelled: 'LINE was not connected because the request was cancelled.',
      failed: 'Could not connect LINE. Please try again.',
    };
    let csrfToken = '';
    async function request(url, options) {
      const response = await fetch(url, { cache: 'no-store', ...options });
      if (response.status === 401) { location.replace('/'); throw new Error('signed out'); }
      if (!response.ok) throw new Error('request failed');
      return response.status === 204 ? null : response.json();
    }
    function show({ configured, linked, reachable }) {
      connect.hidden = !configured || (linked && reachable !== false);
      connect.textContent = linked ? 'Add Run Together on LINE' : 'Connect LINE';
      unlink.hidden = !linked;
      hint.hidden = !configured || linked;
      if (!configured) status.textContent = 'LINE reminders are not available yet.';
      else if (!linked) status.textContent = 'LINE is not connected.';
      else if (reachable === false) status.textContent = 'LINE is connected, but messages cannot reach you. Add or unblock Run Together on LINE to receive reminders.';
      else status.textContent = 'LINE is connected. Reminders are on.';
    }
    async function load() {
      connect.disabled = unlink.disabled = false;
      try {
        csrfToken = (await request('/api/session')).csrfToken;
        show(await request('/api/line/status'));
      } catch {
        status.textContent = 'Could not check your LINE connection. Please reload the page.';
      }
    }
    async function act(button, action) {
      message.textContent = '';
      button.disabled = true;
      try {
        await action();
      } catch {
        message.textContent = 'Something went wrong. Please try again.';
        button.disabled = false;
      }
    }
    connect.addEventListener('click', () => act(connect, async () => {
      location.href = (await request('/api/line/connect', { method: 'POST', headers: { 'x-csrf-token': csrfToken } })).url;
    }));
    unlink.addEventListener('click', () => act(unlink, async () => {
      await request('/api/line/link', { method: 'DELETE', headers: { 'x-csrf-token': csrfToken } });
      await load();
    }));
    message.textContent = results[new URLSearchParams(location.search).get('result')] ?? '';
    window.addEventListener('pageshow', load);
  `,
});

const lineSessionMissingPage = () => page({
  title: 'Run Together | LINE reminders',
  content: `<section>
    <h1>LINE is not connected yet</h1>
    <p>Open Run Together in the browser you normally use, sign in, and choose LINE reminders again.</p>
    <a href="/" class="button">Sign in</a>
  </section>`,
});

const adminPage = (returnTo = '/rooms') => page({
  title: 'Run Together | ผู้ดูแลระบบ / Admin',
  content: `<section id="admin-content">
    <h1>ผู้ดูแลระบบ / Admin</h1>
    <p>จัดการผู้ใช้ / Manage users</p>
    <a id="admin-return" href="${escapeHtml(returnTo)}" class="button">กลับไปหน้าโหวต / Back to room</a>
    <p id="admin-message" class="message" role="status"></p>
    <p>Time zone: Asia/Bangkok</p>
    <div id="admin-users" aria-live="polite"></div>
  </section>`,
  script: `
    import { formatDateTime } from '/date-time.js?v=issue-27';
    const message = document.querySelector('#admin-message');
    const usersRegion = document.querySelector('#admin-users');
    let csrfToken = '';
    function addText(parent, tag, text) { const element = document.createElement(tag); element.textContent = text; parent.append(element); return element; }
    function showError(result) { message.textContent = result.message || 'เกิดข้อผิดพลาด / Something went wrong.'; }
    function makeTrashButton(userName) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'delete-user'; button.setAttribute('aria-label', 'Delete ' + userName); button.title = 'Delete ' + userName;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M6 7h12m-9 0V5h6v2m-8 0 1 13h4 4l1-13M10 11v5m4-5v5'); path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '2');
      svg.append(path); button.append(svg); return button;
    }
    function makeDialog({ user, kind, onConfirm }) {
      const dialog = document.createElement('dialog');
      dialog.setAttribute('aria-labelledby', kind + '-title-' + user.id);
      const title = addText(dialog, 'h2', kind === 'reset' ? 'Reset votes for ' + user.displayName : 'Delete ' + user.displayName);
      title.id = kind + '-title-' + user.id;
      const detail = kind === 'reset'
        ? 'All votes for this user will be removed. The account and sessions stay active.'
        : 'The account, votes, and sessions will be permanently deleted.';
      addText(dialog, 'p', detail);
      const actions = document.createElement('div'); actions.className = 'dialog-actions';
      const confirm = document.createElement('button'); confirm.type = 'button'; confirm.textContent = kind === 'reset' ? 'Yes, reset votes' : 'Yes, delete user';
      const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'secondary'; cancel.textContent = 'No, cancel';
      const close = document.createElement('button'); close.type = 'button'; close.className = 'dialog-close'; close.setAttribute('aria-label', 'Close ' + kind + ' dialog'); close.textContent = 'Close';
      actions.append(confirm, cancel, close); dialog.append(actions); document.body.append(dialog);
      dialog.dataset.requestId = '';
      dialog.addEventListener('close', () => { dialog.dataset.requestId = ''; });
      cancel.addEventListener('click', () => dialog.close());
      close.addEventListener('click', () => dialog.close());
      dialog.addEventListener('cancel', () => { dialog.close(); });
      confirm.addEventListener('click', () => onConfirm({ dialog, confirm }));
      return { dialog, confirm, cancel };
    }
    function renderUsers(users) {
      usersRegion.replaceChildren();
      users.forEach((user) => {
        const article = document.createElement('article'); article.className = 'admin-user';
        const heading = document.createElement('div'); heading.className = 'admin-user-heading';
        addText(heading, 'h2', user.displayName + ' / ' + user.role);
        const metadata = document.createElement('dl'); metadata.className = 'admin-user-metadata';
        const created = document.createElement('div'); created.className = 'admin-user-metadata-item';
        addText(created, 'dt', 'Created'); addText(created, 'dd', formatDateTime(user.createdAt));
        const updated = document.createElement('div'); updated.className = 'admin-user-metadata-item';
        addText(updated, 'dt', 'Updated'); addText(updated, 'dd', formatDateTime(user.updatedAt));
        metadata.append(created, updated); article.append(metadata);
        if (user.role === 'user') {
          const resetForm = document.createElement('form');
          resetForm.className = 'actions';
          const resetInput = document.createElement('input');
          resetInput.name = 'newPin'; resetInput.type = 'password'; resetInput.inputMode = 'numeric'; resetInput.pattern = '[0-9]{4}'; resetInput.maxLength = 4; resetInput.required = true; resetInput.placeholder = 'PIN 4 หลัก / 4-digit PIN';
          const resetConfirm = document.createElement('input');
          resetConfirm.name = 'newPinConfirmation'; resetConfirm.type = 'password'; resetConfirm.inputMode = 'numeric'; resetConfirm.pattern = '[0-9]{4}'; resetConfirm.maxLength = 4; resetConfirm.required = true; resetConfirm.placeholder = 'ยืนยัน PIN / Confirm PIN';
          const resetButton = document.createElement('button'); resetButton.textContent = 'รีเซ็ต PIN / Reset PIN';
          resetForm.append(resetInput, resetConfirm, resetButton);
          resetForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const form = new FormData(resetForm);
            const response = await fetch('/api/admin/users/' + encodeURIComponent(user.id) + '/pin', { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify(Object.fromEntries(form)) });
            if (response.ok) { resetForm.reset(); message.textContent = 'รีเซ็ต PIN สำเร็จ / PIN reset successfully.'; } else showError(await response.json());
          });
          const resetLabel = document.createElement('label'); resetLabel.className = 'admin-reset-toggle';
          const resetToggle = document.createElement('input'); resetToggle.type = 'checkbox'; resetToggle.setAttribute('aria-label', 'Reset votes for ' + user.displayName);
          resetLabel.append(resetToggle, document.createTextNode(' Reset votes for ' + user.displayName));
          const deleteButton = makeTrashButton(user.displayName); heading.append(deleteButton); article.prepend(heading); article.append(resetForm, resetLabel);
          const reset = makeDialog({ user, kind: 'reset', onConfirm: ({ dialog, confirm }) => submitAction({ user, kind: 'reset', dialog, confirm, resetToggle }) });
          const deletion = makeDialog({ user, kind: 'delete', onConfirm: ({ dialog, confirm }) => submitAction({ user, kind: 'delete', dialog, confirm, resetToggle }) });
          reset.dialog.addEventListener('close', () => { resetToggle.checked = false; });
          resetToggle.addEventListener('change', () => {
            if (!resetToggle.checked) return;
            reset.dialog.dataset.requestId = crypto.randomUUID(); reset.dialog.showModal(); reset.cancel.focus();
          });
          deleteButton.addEventListener('click', () => {
            deletion.dialog.dataset.requestId = crypto.randomUUID(); deletion.dialog.showModal(); deletion.cancel.focus();
          });
        } else {
          article.prepend(heading);
        }
        usersRegion.append(article);
      });
    }
    async function submitAction({ user, kind, dialog, confirm, resetToggle }) {
      if (confirm.disabled) return;
      const row = resetToggle.closest('.admin-user');
      const rowControls = row.querySelectorAll('button, input'); rowControls.forEach((control) => { control.disabled = true; });
      confirm.disabled = true;
      try {
        const response = await fetch('/api/admin/users/' + encodeURIComponent(user.id) + (kind === 'reset' ? '/votes' : ''), {
          method: 'DELETE', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
          body: JSON.stringify({ confirmation: true, requestId: dialog.dataset.requestId }),
        });
        const result = await response.json();
        if (response.status === 404) { showError(result); dialog.close(); await loadUsers(); return; }
        if (!response.ok) { showError(result); return; }
        message.textContent = kind === 'reset' ? 'Votes reset successfully.' : 'User deleted successfully.';
        dialog.close();
        if (kind === 'delete') await loadUsers();
      } catch { message.textContent = 'ดำเนินการไม่สำเร็จ / Could not complete the action.'; }
      finally { if (dialog.open) confirm.disabled = false; rowControls.forEach((control) => { control.disabled = false; }); resetToggle.checked = false; }
    }
    async function loadUsers() {
      const response = await fetch('/api/admin/users', { cache: 'no-store' });
      if (response.status === 401) { location.replace('/'); return; }
      if (response.status === 403) { location.replace(${JSON.stringify(returnTo)}); return; }
      if (!response.ok) { showError(await response.json()); return; }
      renderUsers((await response.json()).users);
    }
    async function loadSession() {
      const response = await fetch('/api/session', { cache: 'no-store' });
      if (!response.ok) { location.replace('/'); return; }
      const session = await response.json();
      if (session.role !== 'admin') { location.replace(${JSON.stringify(returnTo)}); return; }
      csrfToken = session.csrfToken; await loadUsers();
    }
    loadSession();
  `,
});

export function createApp({ databaseReady = false, database, env = process.env, now = () => new Date(), line = null, onVoteChanged = () => {}, onRunEventChanged = () => {}, onUserSessionsRevoked = () => {}, onUserDeleted = () => {}, onWeekReset = () => {}, onRoomSummaryChanged = () => {}, onRoomDeleted = () => {} } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(PUBLIC_DIRECTORY, {
    index: false,
    dotfiles: 'ignore',
    setHeaders(response, filePath) {
      response.setHeader('Cache-Control', filePath.endsWith('/sw.js') ? 'no-cache' : 'public, max-age=0, must-revalidate');
    },
  }));
  const auth = database ? createAuthService({ database, env, now }) : null;

  const sendError = (response, error) => {
    const safe = error instanceof AuthError || error instanceof AdminActionError || error instanceof VoteError || error instanceof RunEventError
      ? error
      : new AuthError(500, 'SERVER_ERROR', 'เกิดข้อผิดพลาด กรุณาลองใหม่ / Something went wrong; please try again.');
    if (!(error instanceof AuthError) && !(error instanceof AdminActionError) && !(error instanceof VoteError) && !(error instanceof RunEventError)) console.error('Request failed:', error);
    response.status(safe.status).json({ code: safe.code, message: safe.message });
  };

  function requireRoom(roomId) {
    const room = getRoom(database, { roomId });
    if (!room) throw new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.');
    return room;
  }

  function requireRoomMember(room, session) {
    if (!hasRoomMember(database, { roomId: room.id, userId: session.user_id })) {
      throw new AuthError(403, 'ROOM_MEMBERSHIP_REQUIRED', 'Enter this room before using its board.');
    }
  }

  function requireRoomManager(room, session) {
    if (session.role !== 'admin' && room.ownerUserId !== session.user_id) {
      throw new AuthError(403, 'ROOM_OWNER_REQUIRED', 'Room owner or application admin access is required.');
    }
  }

  function roomScopedEventResult(roomId, result) {
    return {
      ...result,
      roomId,
      event: result.event ? { ...result.event, roomId } : null,
    };
  }

  app.get('/health', (_request, response) => {
    response.json({
      status: 'ok',
      database: databaseReady ? 'ready' : 'not_ready',
      timeZone: CANONICAL_TIME_ZONE,
    });
  });

  app.get('/offline', (_request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.sendFile(fileURLToPath(new URL('../public/offline.html', import.meta.url)));
  });

  app.get('/', (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const session = auth?.findSession(request, response);
    const loginReturn = safeLoginReturn(request.query.returnTo);
    if (session) {
      const roomPath = loginReturn ? safeRoomReturn(loginReturn.roomPath, session, database) : '/rooms';
      return response.redirect(roomPath === '/rooms' ? roomPath : `${roomPath}${loginReturn.search}`);
    }
    response.type('html').send(loginPage(loginReturn
      ? `/?returnTo=${encodeURIComponent(`${loginReturn.roomPath}${loginReturn.search}`)}`
      : '/rooms'));
  });

  app.get('/register', (_request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.type('html').send(registerPage());
  });

  app.get('/vote-board.js', (_request, response) => response.type('application/javascript').send(voteBoardScript));

  app.get('/calendar.js', (_request, response) => response.type('application/javascript').send(calendarScript));

  app.get('/date-time.js', (_request, response) => response.type('application/javascript').send(dateTimeScript));

  app.get('/run-events.js', (_request, response) => response.type('application/javascript').send(runEventsScript));

  app.get('/room-contract.js', (_request, response) => response.type('application/javascript').send(roomContractScript));

  app.get('/room-list.js', (_request, response) => response.type('application/javascript').send(roomListScript));

  app.get('/profile-menu.js', (_request, response) => response.type('application/javascript').send(profileMenuScript));

  app.get('/pwa-contract.js', (_request, response) => {
    response.setHeader('Cache-Control', 'no-cache');
    response.type('application/javascript').send(pwaContractScript);
  });

  if (auth) {
    app.get('/rooms', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      if (!auth.requireSession(request, response)) return;
      response.type('html').send(roomListPage());
    });

    app.post('/api/auth/register', async (request, response) => {
      try {
        auth.assertSameOrigin(request);
        const result = await auth.register({ ...request.body, sourceKey: auth.effectiveSourceKey(request) });
        response.status(201).setHeader('set-cookie', auth.sessionCookie(result.session.token, result.session.expiresAt));
        response.json({ user: result.user, sessionRestored: true });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.post('/api/auth/login', async (request, response) => {
      try {
        auth.assertSameOrigin(request);
        const result = await auth.login(request.body);
        response.setHeader('set-cookie', auth.sessionCookie(result.session.token, result.session.expiresAt));
        response.json({ user: result.user, sessionRestored: true });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/api/session', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (session) response.json(auth.sessionPayload(session));
    });

    app.get('/api/rooms', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      const rooms = listRooms(database, { now, currentUserId: session.user_id })
        .map((room) => ({
          ...room,
          canEdit: room.ownerUserId === session.user_id,
          canDelete: room.ownerUserId === session.user_id || session.role === 'admin',
        }));
      response.json({
        rooms,
        upcomingSchedule: getPersonalUpcomingSchedule(database, { currentUserId: session.user_id, now }),
      });
    });

    app.post('/api/rooms', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const body = request.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).some((key) => !['title', 'icon', 'venue', 'time'].includes(key))
          || !Object.hasOwn(body, 'title')) {
          throw new AuthError(400, 'INVALID_ROOM_REQUEST', 'Room title and supported icon are required.');
        }
        if (body.icon !== undefined && !ROOM_ICONS.includes(body.icon)) {
          throw new AuthError(400, 'INVALID_ROOM_ICON', 'The room icon is not supported.');
        }
        const room = createRoom(database, {
          creatorUserId: session.user_id,
          title: body.title,
          icon: body.icon ?? DEFAULT_ROOM_ICON,
          venue: body.venue === undefined ? '' : body.venue,
          time: body.time === undefined ? '' : body.time,
          now,
        });
        const summary = getRoomSummary(database, { roomId: room.id, now });
        onRoomSummaryChanged(room.id);
        response.status(201).json({ room: { ...room, summary } });
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) {
          sendError(response, new AuthError(400, 'INVALID_ROOM_REQUEST', 'Room title, venue, time, or icon is invalid.', { cause: error }));
          return;
        }
        sendError(response, error);
      }
    });

    app.get('/api/rooms/:roomId', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      const room = getRoom(database, { roomId: request.params.roomId });
      if (!room) {
        sendError(response, new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.'));
        return;
      }
      response.json({ room: { ...room, summary: getRoomSummary(database, { roomId: room.id, now }) } });
    });

    app.post('/api/rooms/:roomId/enter', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = getRoom(database, { roomId: request.params.roomId });
        if (!room) throw new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.');
        const membership = addRoomMember(database, { roomId: room.id, userId: session.user_id, now });
        response.json({ room: { ...room, summary: getRoomSummary(database, { roomId: room.id, now }) }, membership });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.put('/api/rooms/:roomId', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const body = request.body;
        const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
        if (!body || typeof body !== 'object' || Array.isArray(body) || keys.length === 0
          || keys.some((key) => !['title', 'icon', 'venue', 'time'].includes(key))) {
          throw new AuthError(400, 'INVALID_ROOM_REQUEST', 'Only room title, icon, venue, or time can be changed.');
        }
        if (body.icon !== undefined && !ROOM_ICONS.includes(body.icon)) {
          throw new AuthError(400, 'INVALID_ROOM_ICON', 'The room icon is not supported.');
        }
        const room = getRoom(database, { roomId: request.params.roomId });
        if (!room) throw new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.');
        if (room.ownerUserId !== session.user_id) {
          throw new AuthError(403, 'ROOM_OWNER_REQUIRED', 'Only the room owner can change its metadata.');
        }
        const updated = updateRoomMetadata(database, { roomId: room.id, ...body });
        const summary = getRoomSummary(database, { roomId: room.id, now });
        onRoomSummaryChanged(room.id);
        response.json({ room: { ...updated, summary } });
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) {
          sendError(response, new AuthError(400, 'INVALID_ROOM_REQUEST', 'Room title, venue, time, or icon is invalid.', { cause: error }));
          return;
        }
        sendError(response, error);
      }
    });

    app.delete('/api/rooms/:roomId', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const body = request.body;
        if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).length !== 1 || body.confirmation !== true) {
          throw new AuthError(400, 'ROOM_DELETE_CONFIRMATION_REQUIRED', 'Explicit room deletion confirmation is required.');
        }
        const room = getRoom(database, { roomId: request.params.roomId });
        if (!room) throw new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.');
        if (session.role !== 'admin' && room.ownerUserId !== session.user_id) {
          throw new AuthError(403, 'ROOM_OWNER_REQUIRED', 'Room owner or application admin access is required.');
        }
        const result = deleteRoom(database, { roomId: room.id });
        if (!result) throw new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.');
        onRoomDeleted(result.deletedRoomId);
        response.status(200).json(result);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/api/rooms/:roomId/weeks/:monday', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        const room = requireRoom(request.params.roomId);
        requireRoomMember(room, session);
        const monday = requestedWeek(request.params.monday, now);
        const state = getWeekState(database, { roomId: room.id, monday, currentUserId: session.user_id, now });
        response.json({
          ...state,
          roomId: room.id,
          events: state.events.map((event) => ({ ...event, roomId: room.id })),
        });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/api/rooms/:roomId/vote-timeline', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        const room = requireRoom(request.params.roomId);
        requireRoomMember(room, session);
        response.json({ roomId: room.id, ...getEligiblePeriodVoteTotals(database, { roomId: room.id, now }) });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.put('/api/rooms/:roomId/votes/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = requireRoom(request.params.roomId);
        requireRoomMember(room, session);
        assertVoteBody(request.body);
        const result = setVote(database, {
          roomId: room.id, userId: session.user_id, voteDate: request.params.date, now, body: request.body,
        });
        const patch = { ...result.patch, roomId: room.id };
        if (result.changed) {
          onVoteChanged(room.id, result.patch.date);
        }
        response.json(patch);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.post('/api/rooms/:roomId/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = requireRoom(request.params.roomId);
        requireRoomMember(room, session);
        const { requestId } = runEventActionBody(request.body, { proposal: true });
        const result = proposeRunEvent(database, {
          roomId: room.id, userId: session.user_id, eventDate: request.params.date, requestId, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.status(result.changed ? 201 : 200).json(roomScopedEventResult(room.id, result));
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/rooms/:roomId/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = requireRoom(request.params.roomId);
        requireRoomMember(room, session);
        const { eventId, revision, requestId } = runEventActionBody(request.body);
        const result = withdrawRunEvent(database, {
          roomId: room.id, userId: session.user_id, eventDate: request.params.date,
          eventId, revision, requestId, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.json(roomScopedEventResult(room.id, result));
      } catch (error) {
        sendError(response, error);
      }
    });

    app.put('/api/rooms/:roomId/admin/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = requireRoom(request.params.roomId);
        requireRoomManager(room, session);
        const { eventId, revision, requestId, status } = runEventActionBody(request.body, { status: true });
        const result = setRunEventStatus(database, {
          roomId: room.id, adminUserId: session.user_id, eventDate: request.params.date,
          eventId, revision, requestId, status, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.json(roomScopedEventResult(room.id, result));
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/rooms/:roomId/admin/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = requireRoom(request.params.roomId);
        requireRoomManager(room, session);
        const { eventId, revision, requestId } = runEventActionBody(request.body);
        const result = deleteRunEvent(database, {
          roomId: room.id, adminUserId: session.user_id, eventDate: request.params.date,
          eventId, revision, requestId, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.json(roomScopedEventResult(room.id, result));
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/rooms/:roomId/admin/weeks/:monday/votes', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const room = requireRoom(request.params.roomId);
        requireRoomManager(room, session);
        if (request.body?.confirmation !== true) {
          throw new AuthError(400, 'RESET_CONFIRMATION_REQUIRED', 'Explicit reset confirmation is required.');
        }
        const result = resetWeek(database, { roomId: room.id, monday: request.params.monday, now });
        result.affectedDates.forEach((date) => onVoteChanged(room.id, date));
        onWeekReset(room.id, result.monday, result.sunday);
        response.status(204).end();
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/admin', (request, response) => {
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      response.setHeader('Cache-Control', 'no-store');
      response.type('html').send(adminPage(safeRoomReturn(request.query.returnTo, session, database)));
    });

    app.get('/change-pin', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      response.type('html').send(changePinPage(safeRoomReturn(request.query.returnTo, session, database)));
    });

    app.get('/line', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      response.type('html').send(linePage(safeRoomReturn(request.query.returnTo, session, database)));
    });

    app.get('/line/callback', async (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.findSession(request, response);
      if (!session) {
        response.status(401).type('html').send(lineSessionMissingPage());
        return;
      }
      const { code, error, state } = request.query;
      if (error) {
        response.redirect('/line?result=cancelled');
        return;
      }
      if (!line || typeof code !== 'string' || !isValidLinkState(session, state, now)) {
        response.redirect('/line?result=failed');
        return;
      }
      try {
        const lineUserId = await line.userIdFromCode(code);
        saveLineLink(database, { userId: session.user_id, lineUserId, now });
        response.redirect('/line');
      } catch (failure) {
        console.error(failure instanceof LineRequestError ? failure.message : `LINE link failed: ${failure.code ?? failure.name}`);
        response.redirect('/line?result=failed');
      }
    });

    app.get('/api/line/status', async (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      const lineUserId = getLineUserId(database, session.user_id);
      const reachable = line && lineUserId ? await line.isReachable(lineUserId) : null;
      response.json({ configured: Boolean(line), linked: Boolean(lineUserId), reachable });
    });

    app.post('/api/line/connect', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        if (!line) throw new AuthError(503, 'LINE_NOT_CONFIGURED', 'LINE reminders are not available yet.');
        response.json({ url: line.loginUrl(createLinkState(session, now)) });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/line/link', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        removeLineLink(database, session.user_id);
        response.status(204).end();
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/api/admin/users', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      response.json({ users: listUsers(database) });
    });

    app.put('/api/admin/users/:id/pin', async (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const userId = Number(request.params.id);
        if (!Number.isSafeInteger(userId) || userId < 1) throw new AuthError(400, 'INVALID_USER_ID', 'ผู้ใช้ไม่ถูกต้อง / The user is invalid.');
        await auth.resetUserPin(userId, request.body);
        onUserSessionsRevoked(userId);
        response.status(204).end();
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/admin/users/:id/votes', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const userId = Number(request.params.id);
        if (!Number.isSafeInteger(userId) || userId < 1) throw new AdminActionError(400, 'INVALID_USER_ID', 'ผู้ใช้ไม่ถูกต้อง / The user is invalid.');
        const { requestId } = adminActionBody(request.body);
        const result = resetUserVotes(database, { adminUserId: session.user_id, targetUserId: userId, requestId, now });
        if (!result.replayed) result.affectedRoomDates.forEach(({ roomId, date }) => onVoteChanged(roomId, date));
        response.json({ deletedVoteCount: result.deletedVoteCount, requestId: result.requestId, replayed: result.replayed });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/admin/users/:id', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const userId = Number(request.params.id);
        if (!Number.isSafeInteger(userId) || userId < 1) throw new AdminActionError(400, 'INVALID_USER_ID', 'ผู้ใช้ไม่ถูกต้อง / The user is invalid.');
        const { requestId } = adminActionBody(request.body);
        const deletion = deleteUserWithAudit(database, { adminUserId: session.user_id, targetUserId: userId, requestId, now });
        if (!deletion.replayed) onUserDeleted(userId, deletion.affectedRoomDates, deletion.transferredRoomIds);
        response.json({ deletedVoteCount: deletion.deletedVoteCount, requestId: deletion.requestId, replayed: deletion.replayed });
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/admin/weeks/:monday/votes', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        if (request.body?.confirmation !== true) {
          throw new AuthError(400, 'RESET_CONFIRMATION_REQUIRED', 'ต้องยืนยันการรีเซ็ต / Explicit reset confirmation is required.');
        }
        const room = requireRoom(LEGACY_ROOM_ID);
        const result = resetWeek(database, { roomId: room.id, monday: request.params.monday, now });
        result.affectedDates.forEach((date) => onVoteChanged(room.id, date));
        onWeekReset(room.id, result.monday, result.sunday);
        response.status(204).end();
      } catch (error) {
        sendError(response, error);
      }
    });

    app.post('/api/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const { requestId } = runEventActionBody(request.body, { proposal: true });
        const room = requireRoom(LEGACY_ROOM_ID);
        const result = proposeRunEvent(database, { roomId: room.id, userId: session.user_id, eventDate: request.params.date, requestId, now });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.status(result.changed ? 201 : 200).json(result);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const { eventId, revision, requestId } = runEventActionBody(request.body);
        const room = requireRoom(LEGACY_ROOM_ID);
        const result = withdrawRunEvent(database, {
          roomId: room.id, userId: session.user_id, eventDate: request.params.date, eventId, revision, requestId, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.json(result);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.put('/api/admin/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const { eventId, revision, requestId, status } = runEventActionBody(request.body, { status: true });
        const room = requireRoom(LEGACY_ROOM_ID);
        const result = setRunEventStatus(database, {
          roomId: room.id, adminUserId: session.user_id, eventDate: request.params.date,
          eventId, revision, requestId, status, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.json(result);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.delete('/api/admin/events/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireAdmin(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        const { eventId, revision, requestId } = runEventActionBody(request.body);
        const room = requireRoom(LEGACY_ROOM_ID);
        const result = deleteRunEvent(database, {
          roomId: room.id, adminUserId: session.user_id, eventDate: request.params.date,
          eventId, revision, requestId, now,
        });
        if (result.changed) onRunEventChanged(room.id, request.params.date);
        response.json(result);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/api/weeks/:monday', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        const monday = requestedWeek(request.params.monday, now);
        const room = requireRoom(LEGACY_ROOM_ID);
        response.json(getWeekState(database, { roomId: room.id, monday, currentUserId: session.user_id, now }));
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get('/api/vote-timeline', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        const room = requireRoom(LEGACY_ROOM_ID);
        response.json(getEligiblePeriodVoteTotals(database, { roomId: room.id, now }));
      } catch (error) {
        sendError(response, error);
      }
    });

    app.put('/api/votes/:date', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        assertVoteBody(request.body);
        const room = requireRoom(LEGACY_ROOM_ID);
        const result = setVote(database, {
          roomId: room.id,
          userId: session.user_id,
          voteDate: request.params.date,
          now,
          body: request.body,
        });
        if (result.changed) onVoteChanged(room.id, result.patch.date);
        response.json(result.patch);
      } catch (error) {
        sendError(response, error);
      }
    });

    app.get(['/vote', '/vote/:roomId'], (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      if (!request.params.roomId) {
        response.redirect('/rooms');
        return;
      }
      const room = request.params.roomId
        ? getRoom(database, { roomId: request.params.roomId })
        : getRoom(database, { roomId: LEGACY_ROOM_ID });
      if (!room) {
        sendError(response, new AuthError(404, 'ROOM_NOT_FOUND', 'The room was not found.'));
        return;
      }
      if (!hasRoomMember(database, { roomId: room.id, userId: session.user_id })) {
        sendError(response, new AuthError(403, 'ROOM_MEMBERSHIP_REQUIRED', 'Enter this room before opening its board.'));
        return;
      }
      const currentWeek = getCurrentWeekMonday(now);
      const initialNavigation = requestedRoomNavigation(request.query.date, now);
      const canManageRoom = session.role === 'admin' || room.ownerUserId === session.user_id;
      const roomApiPrefix = `/api/rooms/${encodeURIComponent(room.id)}`;
      const roomDetails = [
        room.venue ? `at ${room.venue}` : '',
        formatBangkokRoomTime(room.time) ? `on ${formatBangkokRoomTime(room.time)}` : '',
      ].filter(Boolean).join(' ');
      const roomControls = `${canManageRoom ? '<button id="reset-week" type="button" class="admin-action" hidden>Reset votes</button>' : ''}`;
      const resetControl = roomControls ? `<div class="actions">${roomControls}</div>` : '';
      response.type('html').send(page({
        title: `Run Together | ${escapeHtml(room.title)}`,
        mainClass: 'vote-page-main',
        scriptSrc: '/socket.io/socket.io.js',
        content: `<p id="reconnect-status" class="message" role="status" aria-live="polite">Checking session and room access… / กำลังตรวจสอบเซสชันและสิทธิ์เข้าห้อง…</p>
        <section id="protected-content" hidden data-room-id="${room.id}">
          <header id="room-page-header" class="room-page-header">
            <div id="room-information" class="room-page-header__identity">
              <h1 id="room-information-heading"><span id="room-number">Room ${String(room.displayNumber).padStart(2, '0')} : </span><span id="room-heading">${escapeHtml(room.title)}</span></h1>
              <p id="room-information-details" class="room-page-metadata" aria-label="Room venue and Bangkok time"${roomDetails ? '' : ' hidden'}>${escapeHtml(roomDetails)}</p>
            </div>
            <div class="room-page-header__actions">
              <div id="vote-profile-menu" data-return-to="/vote/${room.id}"></div>
              <a id="back-to-rooms" class="button" href="/rooms" aria-label="Back to rooms">
                <span>Back</span>
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M10 3H4v18h6M14 7l5 5-5 5M19 12H8" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>
              </a>
            </div>
          </header>
          <section id="vote-timeline" class="vote-timeline" aria-labelledby="vote-timeline-heading">
            <h2 id="vote-timeline-heading">Vote timeline</h2>
            <p id="vote-timeline-range" class="vote-timeline__range" role="status">Loading vote totals…</p>
            <ol id="vote-timeline-days" class="vote-timeline__days" aria-label="Daily vote totals in chronological order"></ol>
          </section>
          <div id="vote-page-identity" class="vote-page-identity" aria-label="Selected week">
            <span id="week-heading">Week</span>
          </div>
          <p id="message" class="message" role="status"></p>
          <ol id="run-events" class="run-event-list" aria-label="Run events"></ol>
          <ol id="week-days" class="vote-board" aria-label="Seven-day voting board / กระดานเลือกวันทั้งเจ็ด"></ol>
          <nav class="week-navigation actions" aria-label="Week navigation">
            <button id="previous-week" type="button" class="secondary" aria-label="Previous week">&lt;&lt;</button>
            <button id="current-week" type="button">Now</button>
            <button id="next-week" type="button" aria-label="Next week">&gt;&gt;</button>
          </nav>
          ${resetControl}
        </section>`,
        script: `import { mountProfileMenu } from '/profile-menu.js?v=issue-61-line-reminders-1';
          import { projectOfflineSnapshot } from '/pwa-contract.js?v=issue-9-pwa-1';
          import { applyVoteCardPresentation, colorForDay, configureVoterNamesMarquee, createScheduledEffectController, createSocketRepairController, createVoterNamesRegion as buildVoterNamesRegion, createVoteTimelineController, formatDisplayDate, patchVoteDay } from '/vote-board.js?v=issue-47-voter-names-2';
          import { attachHorizontalSwipe, formatRunEventDate, getDateCardSwipeAction, getDateCardSwipePreview, getRunEventBannerSwipeAction, getRunEventBannerSwipePreview, millisecondsUntilBangkokMidnight, sortRunEventsForPresentation } from '/run-events.js?v=issue-34-beam-1';
          import { formatBangkokRoomTime } from '/date-time.js?v=issue-47-room-time-1';
          let csrfToken = '';
          let sessionCheck = 0;
          let sessionCheckInFlight = false;
          let queuedSessionCheck = false;
          let queuedPreserveContent = false;
          let sessionReady = false;
          let offlineScopeGeneration = null;
          let authoritativeRoom = null;
          let weekLoadSequence = 0;
          let roomMetadataSequence = 0;
          let roomUnavailable = false;
          let weekState = null;
          let eventsByDate = new Map();
          let rolloverTimer = null;
          const scheduledEffects = createScheduledEffectController();
          const runEventElements = new Map();
          const runEventHandlers = new Map();
          const pendingEventDates = new Set();
          let isAdmin = false;
          let canManageRoom = ${JSON.stringify(canManageRoom)};
          const currentWeekMonday = '${currentWeek}';
          const initialWeekMonday = '${initialNavigation.initialWeekMonday}';
          const initialTargetDate = ${JSON.stringify(initialNavigation.targetDate)};
          let pendingTargetDate = initialTargetDate;
          const roomId = '${room.id}';
          const roomApiPrefix = ${JSON.stringify(roomApiPrefix)};
          let weekMonday = initialWeekMonday;
          const protectedContent = document.querySelector('#protected-content');
          const profileRoot = document.querySelector('#vote-profile-menu');
          let profileMenu;
          const weekHeading = document.querySelector('#week-heading');
          const roomHeading = document.querySelector('#room-heading');
          const roomNumber = document.querySelector('#room-number');
          const roomInformationDetails = document.querySelector('#room-information-details');
          const weekDays = document.querySelector('#week-days');
          const timelineDays = document.querySelector('#vote-timeline-days');
          const timelineRange = document.querySelector('#vote-timeline-range');
          const previousWeek = document.querySelector('#previous-week');
          const currentWeekButton = document.querySelector('#current-week');
          const nextWeek = document.querySelector('#next-week');
          const resetWeek = document.querySelector('#reset-week');
          const reconnectStatus = document.querySelector('#reconnect-status');

          const message = document.querySelector('#message');
          const runEvents = document.querySelector('#run-events');
          function roomApiPath(_legacyPath, scopedPath) { return roomApiPrefix + scopedPath; }
          function guardProtectedContent({ preserveContent = false, invalidateSessionCheck = true } = {}) {
            if (invalidateSessionCheck) sessionCheck += 1;
            sessionReady = false;
            weekLoadSequence += 1;
            roomMetadataSequence += 1;
            window.clearTimeout(rolloverTimer);
            window.runTogetherPwa?.pauseCapture();
            csrfToken = '';
            if (preserveContent) {
              protectedContent.inert = true;
              return;
            }
            pendingEventDates.clear();
            protectedContent.hidden = true;
            protectedContent.inert = true;
            profileMenu?.destroy();
            profileMenu = null;
            weekDays.replaceChildren();
            runEvents.replaceChildren();
            timelineDays.replaceChildren();
            scheduledEffects.sync('banner', []);
            scheduledEffects.sync('date-card', []);
            scheduledEffects.sync('timeline', []);
            runEventHandlers.forEach(({ abort, disposeSwipe }) => { abort.abort(); disposeSwipe?.(); });
            runEventHandlers.clear();
            runEventElements.clear();
            weekState = null;
            eventsByDate = new Map();
            message.textContent = '';
          }
          function redirectToLogin() { guardProtectedContent(); location.replace('/'); }
          function exitDeletedRoom() { if (roomUnavailable) return; roomUnavailable = true; guardProtectedContent(); if (socket.connected) socket.emit('room:unsubscribe', { roomId }); location.replace('/rooms'); }
          function handleDeletedRoomResponse(response, result) { if (response.status !== 404 || result?.code !== 'ROOM_NOT_FOUND') return false; exitDeletedRoom(); return true; }
          function addText(parent, tag, text) { const element = document.createElement(tag); element.textContent = text; parent.append(element); return element; }
          function renderRoomMetadata(room) {
            roomNumber.textContent = 'Room ' + String(room.displayNumber).padStart(2, '0') + ' : ';
            roomHeading.textContent = room.title;
            const venue = typeof room.venue === 'string' ? room.venue : '';
            const time = typeof room.time === 'string' ? room.time : '';
            const details = [venue ? 'at ' + venue : '', formatBangkokRoomTime(time) ? 'on ' + formatBangkokRoomTime(time) : '']
              .filter(Boolean).join(' ');
            roomInformationDetails.textContent = details;
            roomInformationDetails.hidden = details.length === 0;
          }
          function persistOfflineSnapshot() {
            if (!sessionReady || !authoritativeRoom || !weekState || !Number.isSafeInteger(offlineScopeGeneration)
              || navigator.onLine === false || !window.runTogetherPwa) return;
            try {
              const snapshot = projectOfflineSnapshot({
                room: authoritativeRoom,
                weekState: {
                  roomId,
                  week: weekState.week,
                  days: weekState.days,
                  events: weekState.events,
                },
              });
              void window.runTogetherPwa.saveSnapshot(snapshot, offlineScopeGeneration).catch(() => {});
            } catch {}
          }
          function applyRoomMetadata(room) {
            if (roomUnavailable || room?.id !== roomId || typeof room.title !== 'string') return;
            roomMetadataSequence += 1;
            authoritativeRoom = {
              id: room.id,
              displayNumber: room.displayNumber,
              title: room.title,
              venue: typeof room.venue === 'string' ? room.venue : '',
              time: typeof room.time === 'string' ? room.time : '',
            };
            renderRoomMetadata(authoritativeRoom);
            persistOfflineSnapshot();
          }
          async function refreshRoomMetadata() {
            const sequence = ++roomMetadataSequence;
            try {
              const response = await fetch('/api/rooms/' + encodeURIComponent(roomId), { cache: 'no-store' });
              const result = await response.json();
              if (roomUnavailable) return false;
              if (response.status === 401) { redirectToLogin(); return false; }
              if (handleDeletedRoomResponse(response, result)) return false;
              if (!response.ok || result.room?.id !== roomId || typeof result.room.title !== 'string') return false;
              if (sequence !== roomMetadataSequence) return authoritativeRoom?.id === roomId;
              authoritativeRoom = {
                id: result.room.id,
                displayNumber: result.room.displayNumber,
                title: result.room.title,
                venue: typeof result.room.venue === 'string' ? result.room.venue : '',
                time: typeof result.room.time === 'string' ? result.room.time : '',
              };
              renderRoomMetadata(result.room);
              persistOfflineSnapshot();
              return true;
            } catch { return false; }
          }
          const timelineItemsByDate = new Map();
          const timelineController = createVoteTimelineController({
            render(rows) {
              timelineDays.style.gridTemplateColumns = 'repeat(' + rows.length + ', minmax(0, 1fr))';
              const currentDates = new Set(rows.map(({ date }) => date));
              timelineItemsByDate.forEach((item, date) => {
                if (!currentDates.has(date)) { item.remove(); timelineItemsByDate.delete(date); }
              });
              const items = rows.map((row, index) => {
                let item = timelineItemsByDate.get(row.date);
                if (!item) {
                  item = document.createElement('li');
                  item.className = 'vote-timeline__day';
                  const count = addText(item, 'span', '');
                  count.className = 'vote-timeline__count';
                  const track = document.createElement('span');
                  track.className = 'vote-timeline__track';
                  track.setAttribute('aria-hidden', 'true');
                  const bar = document.createElement('span');
                  bar.className = 'vote-timeline__bar';
                  const cue = document.createElement('span');
                  cue.textContent = '★';
                  cue.className = 'vote-timeline__top-cue';
                  track.append(bar, cue);
                  const date = document.createElement('time');
                  date.className = 'vote-timeline__date';
                  const day = addText(date, 'span', '');
                  const month = addText(date, 'span', '');
                  month.className = 'vote-timeline__month';
                  item.append(count, track, date);
                  timelineItemsByDate.set(row.date, item);
                }
                const [count, track, date] = item.children;
                const [bar, cue] = track.children;
                const [day, month] = date.children;
                item.dataset.date = row.date;
                item.setAttribute('aria-label', row.accessibleLabel);
                count.textContent = String(row.voteCount);
                count.className = 'vote-timeline__count' + (row.showCount ? '' : ' is-zero');
                count.setAttribute('aria-hidden', String(!row.showCount));
                bar.className = 'vote-timeline__bar' + (row.isTopRanked ? ' is-top-ranked' : '') + (row.isScheduled ? ' is-scheduled' : '');
                bar.dataset.date = row.date;
                bar.style.height = row.barHeightPercent + '%';
                cue.hidden = !row.showTopCue;
                date.dateTime = row.date;
                date.className = 'vote-timeline__date' + (row.isScheduled ? ' is-scheduled' : '');
                day.textContent = row.dayLabel;
                month.textContent = row.monthLabel;
                month.hidden = index !== 0 && row.dayLabel !== '1';
                return { row, item, date, bar };
              });
              items.forEach(({ item }, index) => {
                if (timelineDays.children[index] !== item) timelineDays.insertBefore(item, timelineDays.children[index] ?? null);
              });
              scheduledEffects.sync('timeline', items.filter(({ row }) => row.isScheduled).map(({ row, date, bar }) => ({
                key: row.date,
                element: date,
                targets: row.voteCount > 0 ? [date, bar] : [date],
                scheduled: true,
              })));
            },
          });
          async function loadTimeline() {
            let totals;
            try {
              const refreshed = await timelineController.refresh(async () => {
                const response = await fetch(roomApiPath('/api/vote-timeline', '/vote-timeline'), { cache: 'no-store' });
                if (response.status === 401) { redirectToLogin(); throw new Error('unauthenticated'); }
                totals = await response.json();
                if (roomUnavailable) throw new Error('room-unavailable');
                if (handleDeletedRoomResponse(response, totals)) throw new Error('room-unavailable');
                if (!response.ok) throw new Error(totals.message || 'Could not load vote totals.');
                return totals;
              });
              if (refreshed && totals) { timelineRange.textContent = formatDisplayDate(totals.startDate) + ' – ' + formatDisplayDate(totals.endDate) + ' · ★ = highest votes'; return true; }
              return false;
            } catch {
              if (!roomUnavailable) timelineRange.textContent = 'Could not load vote totals.';
              return false;
            }
          }
          const weekdays = [
            { thai: 'จ.', english: 'MON' }, { thai: 'อ.', english: 'TUE' }, { thai: 'พ.', english: 'WED' },
            { thai: 'พฤ.', english: 'THU' }, { thai: 'ศ.', english: 'FRI' }, { thai: 'ส.', english: 'SAT' }, { thai: 'อา.', english: 'SUN' },
          ];
          function appendVoterNames(parent, names) { parent.append(buildVoterNamesRegion(document, names)); }
          function eventActionLabel(action) {
            return action === 'propose' ? 'Propose run' : action === 'withdraw' ? 'Withdraw proposal' : '';
          }
          function makeDayEventAction(row, day) {
            row.querySelector('.run-event-day-action')?.remove();
            const event = eventsByDate.get(day.date);
            const selected = weekState?.currentUserSelectedDates.includes(day.date) ?? false;
            if (!day.eligible || !selected || event?.status === 'scheduled') return;
            const action = event ? 'withdraw' : 'propose';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'run-event-day-action';
            button.dataset.date = day.date;
            button.dataset.runEventAction = action;
            button.setAttribute('aria-label', eventActionLabel(action) + ' on ' + formatRunEventDate(day.date));
            button.textContent = eventActionLabel(action);
            button.disabled = pendingEventDates.has(day.date);
            button.addEventListener('click', () => void submitRunEventAction(day.date, action, event));
            row.append(button);
          }
          function captureDayEventActionFocus(element) {
            const button = element?.closest?.('.run-event-day-action');
            return button ? button.dataset.date : null;
          }
          function restoreDayEventActionFocus(date) {
            if (!date) return;
            const button = weekDays.querySelector('.run-event-day-action[data-date="' + date + '"]');
            if (button && !button.disabled) button.focus({ preventScroll: true });
          }
          function captureRunEventActionFocus(element) {
            const banner = element?.closest?.('.run-event-banner');
            if (!banner) return null;
            if (element.matches('.run-event-actions [data-run-event-status]')) return { date: banner.dataset.date, action: 'status' };
            if (element.matches('.run-event-actions .run-event-delete')) return { date: banner.dataset.date, action: 'delete' };
            return null;
          }
          function restoreRunEventActionFocus(target) {
            if (!target) return;
            const banner = runEventElements.get(target.date);
            const selector = target.action === 'status' ? '.run-event-actions [data-run-event-status]' : '.run-event-actions .run-event-delete';
            const button = banner?.querySelector(selector);
            if (button && !button.disabled) button.focus({ preventScroll: true });
          }
          function renderRunEvents(events) {
            const focusIntent = captureRunEventActionFocus(document.activeElement);
            const presentationEvents = sortRunEventsForPresentation(events);
            const activeDates = new Set(presentationEvents.map(({ date }) => date));
            runEventElements.forEach((banner, date) => {
              if (activeDates.has(date)) return;
              const handlers = runEventHandlers.get(date);
              handlers?.abort.abort();
              handlers?.disposeSwipe?.();
              banner.remove();
              runEventElements.delete(date);
              runEventHandlers.delete(date);
            });
            const banners = presentationEvents.map((event) => {
              let banner = runEventElements.get(event.date);
              if (!banner) {
                banner = document.createElement('li');
                runEventElements.set(event.date, banner);
              }
              const previousHandlers = runEventHandlers.get(event.date);
              previousHandlers?.abort.abort();
              previousHandlers?.disposeSwipe?.();
              const abort = new AbortController();
              banner.replaceChildren();
              banner.className = 'run-event-banner run-event-banner--' + event.status;
              banner.dataset.date = event.date;
              const summary = document.createElement('div');
              summary.className = 'run-event-banner__summary';
              const date = document.createElement('time');
              date.className = 'run-event-banner__date';
              date.dateTime = event.date;
              date.textContent = formatRunEventDate(event.date);
              const status = addText(summary, 'span', event.status === 'scheduled' ? 'Scheduled' : 'Proposed');
              status.className = 'run-event-banner__status';
              addText(summary, 'span', event.voteCount + (event.voteCount === 1 ? ' vote' : ' votes')).className = 'run-event-banner__count';
              summary.prepend(date);
              const voters = addText(banner, 'div', event.voterNames.length ? event.voterNames.join(', ') : 'No voters');
              voters.className = 'run-event-banner__voters';
              voters.setAttribute('aria-label', 'Current voters');
              banner.prepend(summary);
              if (canManageRoom) {
                const actions = document.createElement('div');
                actions.className = 'run-event-actions';
                const toggle = addText(actions, 'button', event.status === 'proposed' ? 'Schedule run' : 'Revert to proposed');
                toggle.type = 'button';
                toggle.dataset.runEventStatus = event.status;
                toggle.disabled = pendingEventDates.has(event.date);
                toggle.addEventListener('click', () => void submitRunEventAction(event.date, event.status === 'proposed' ? 'schedule' : 'revert', event), { signal: abort.signal });
                const remove = addText(actions, 'button', 'Delete event');
                remove.type = 'button';
                remove.className = 'run-event-delete';
                remove.disabled = pendingEventDates.has(event.date);
                remove.addEventListener('click', () => {
                  if (window.confirm('Delete this event permanently? There is no undo.')) {
                    void submitRunEventAction(event.date, 'delete', event);
                  }
                }, { signal: abort.signal });
                banner.append(actions);
                banner.addEventListener('click', (clickEvent) => {
                  if (clickEvent.target.closest('button, a, input, select, textarea')) return;
                  void submitRunEventAction(event.date, event.status === 'proposed' ? 'schedule' : 'revert', event);
                }, { signal: abort.signal });
              }
              const cue = addText(banner, 'span', '');
              cue.className = 'run-event-banner__swipe-cue';
              cue.setAttribute('aria-live', 'polite');
              const disposeSwipe = attachHorizontalSwipe(banner, {
                resolveAction: (deltaX, deltaY) => getRunEventBannerSwipeAction({ deltaX, deltaY, isAdmin: canManageRoom }),
                resolvePreview: (deltaX, deltaY) => getRunEventBannerSwipePreview({ deltaX, deltaY, isAdmin: canManageRoom }),
                onPreview(action, deltaX, ready) {
                  cue.textContent = action ? (ready ? 'Release to delete' : 'Swipe ' + (deltaX < 0 ? 'left' : 'right') + ' to delete') : '';
                  if (action) cue.dataset.destructive = 'true';
                  else cue.removeAttribute('data-destructive');
                },
                onCommit(action) { if (action === 'delete') void submitRunEventAction(event.date, 'delete', event); },
              });
              runEventHandlers.set(event.date, { abort, disposeSwipe });
              return banner;
            });
            banners.forEach((banner, index) => {
              if (runEvents.children[index] !== banner) runEvents.insertBefore(banner, runEvents.children[index] ?? null);
            });
            scheduledEffects.sync('banner', presentationEvents.filter(({ status }) => status === 'scheduled').map((event) => ({
              key: event.date,
              element: runEventElements.get(event.date),
              scheduled: true,
            })));
            if (focusIntent && !pendingEventDates.has(focusIntent.date)) restoreRunEventActionFocus(focusIntent);
          }
          async function submitRunEventAction(date, action, event) {
            if (pendingEventDates.has(date)) return false;
            const originalActiveElement = document.activeElement;
            const focusIntent = captureRunEventActionFocus(originalActiveElement);
            pendingEventDates.add(date);
            runEvents.querySelectorAll('.run-event-actions button').forEach((button) => {
              if (button.closest('.run-event-banner')?.dataset.date === date) button.disabled = true;
            });
            const requestId = crypto.randomUUID();
            let path = roomApiPath('/api/events/' + encodeURIComponent(date), '/events/' + encodeURIComponent(date));
            let method = 'POST';
            let body = { requestId };
            if (action === 'withdraw') {
              method = 'DELETE';
              body = { eventId: event.eventId, revision: event.revision, requestId };
            } else if (action === 'schedule' || action === 'revert') {
              path = roomApiPath('/api/admin/events/' + encodeURIComponent(date), '/admin/events/' + encodeURIComponent(date));
              method = 'PUT';
              body = { eventId: event.eventId, revision: event.revision, requestId, status: action === 'schedule' ? 'scheduled' : 'proposed' };
            } else if (action === 'delete') {
              path = roomApiPath('/api/admin/events/' + encodeURIComponent(date), '/admin/events/' + encodeURIComponent(date));
              method = 'DELETE';
              body = { eventId: event.eventId, revision: event.revision, requestId };
            }
            message.textContent = '';
            try {
              const response = await fetch(path, {
                method,
                headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
                body: JSON.stringify(body),
              });
              if (response.status === 401) { redirectToLogin(); return false; }
              const result = await response.json();
              if (roomUnavailable || handleDeletedRoomResponse(response, result)) return false;
              if (!response.ok) {
                const errorMessage = result.message || 'Could not update the run event.';
                await loadWeek(weekMonday);
                message.textContent = errorMessage;
                return false;
              }
              const [refreshed, timelineRefreshed] = await Promise.all([loadWeek(weekMonday), loadTimeline()]);
              if (!refreshed || !timelineRefreshed) {
                message.textContent = 'Could not refresh the event board. Please reload.';
                return false;
              }
              message.textContent = action === 'propose' ? 'Run proposed.'
                : action === 'withdraw' ? 'Proposal withdrawn.'
                  : action === 'schedule' ? 'Run scheduled.'
                    : action === 'revert' ? 'Run reverted to proposed.' : 'Event deleted.';
              return true;
            } catch {
              if (roomUnavailable) return false;
              const errorMessage = 'Could not update the run event. Please try again.';
              await loadWeek(weekMonday);
              message.textContent = errorMessage;
              return false;
            } finally {
              pendingEventDates.delete(date);
              const dayAction = weekDays.querySelector('.run-event-day-action[data-date="' + date + '"]');
              if (dayAction) dayAction.disabled = false;
              runEvents.querySelectorAll('.run-event-actions button').forEach((button) => {
                if (button.closest('.run-event-banner')?.dataset.date === date) button.disabled = false;
              });
              if (focusIntent && (document.activeElement === document.body || document.activeElement === originalActiveElement)) {
                restoreRunEventActionFocus(focusIntent);
              }
            }
          }
          function renderWeek(state) {
            const dayActionFocus = captureDayEventActionFocus(document.activeElement);
            const deepLinkFocusDate = document.activeElement?.matches('.vote-card.is-deep-link-target, .vote-day.is-deep-link-target')
              ? document.activeElement.dataset.date : null;
            weekState = state;
            eventsByDate = new Map(state.events.map((event) => [event.date, event]));
            renderRunEvents(state.events);
            weekMonday = state.week.monday;
            weekHeading.textContent = 'Week ' + state.week.isoWeek + ' (' + state.week.isoWeekYear + ')';
            previousWeek.disabled = false;
            previousWeek.dataset.monday = state.navigation.previousMonday;
            currentWeekButton.disabled = state.week.monday === currentWeekMonday;
            nextWeek.disabled = !state.navigation.nextMonday;
            nextWeek.dataset.monday = state.navigation.nextMonday || '';
            if (resetWeek) {
              resetWeek.hidden = !(canManageRoom && state.week.resetEligible);
              resetWeek.disabled = resetWeek.hidden;
              resetWeek.dataset.monday = state.week.monday;
              resetWeek.dataset.isoWeek = state.week.isoWeek;
              resetWeek.dataset.isoWeekYear = state.week.isoWeekYear;
              resetWeek.dataset.sunday = state.week.sunday;
            }
            const weeklyMaximum = Math.max(...state.days.map(({ voteCount }) => voteCount), 0);
            const scheduledCards = [];
            const rows = state.days.map((day, index) => {
              const selected = state.currentUserSelectedDates.includes(day.date);
              const isScheduled = eventsByDate.get(day.date)?.status === 'scheduled';
              const weekday = weekdays[index];
              const colors = colorForDay(day.voteCount, weeklyMaximum);
              const displayDate = formatDisplayDate(day.date);
              const [dayNumber, monthName] = displayDate.split(' ');
              const row = document.createElement('li');
              row.className = 'vote-day';
              row.dataset.date = day.date;
              const card = document.createElement('button');
              card.type = 'button';
              card.dataset.date = day.date;
              card.style.setProperty('--day-bg', colors.background);
              card.style.setProperty('--day-fg', colors.foreground);
              const header = document.createElement('span');
              header.className = 'vote-card__header';
              addText(header, 'span', weekday.english).className = 'vote-card__weekday--full';
              addText(header, 'span', weekday.english).className = 'vote-card__weekday--compact';
              addText(header, 'span', displayDate).className = 'vote-card__date--full';
              const compactDate = document.createElement('span');
              compactDate.className = 'vote-card__date--compact';
              addText(compactDate, 'span', dayNumber);
              addText(compactDate, 'span', monthName);
              header.append(compactDate);
              card.append(header);
              addText(card, 'span', String(day.voteCount)).className = 'vote-card__count';
              appendVoterNames(card, day.voterNames);
              const presentation = applyVoteCardPresentation(card, { selected, eligible: day.eligible, voteCount: day.voteCount });
              if (isScheduled) {
                card.classList.add('is-scheduled');
                scheduledCards.push({ key: day.date, element: card, scheduled: true });
              }
              card.setAttribute('aria-label', weekday.english + ', ' + formatDisplayDate(day.date) + ', ' + day.voteCount + ' votes, ' + presentation.accessibleState + (isScheduled ? ', Scheduled run' : ''));
              if (day.eligible) {
                card.addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch') card.classList.add('is-touch-paused'); });
                card.addEventListener('click', () => toggleVote(day.date, card.dataset.selected !== 'true'));
              }
              const swipeCue = addText(card, 'span', '');
              swipeCue.className = 'vote-card__swipe-cue';
              swipeCue.setAttribute('aria-live', 'polite');
              attachHorizontalSwipe(card, {
                resolveAction: (deltaX, deltaY) => getDateCardSwipeAction({
                  deltaX, deltaY,
                  eligible: card.dataset.eligible === 'true',
                  selected: card.dataset.selected === 'true',
                  status: eventsByDate.get(day.date)?.status ?? null,
                }),
                resolvePreview: (deltaX, deltaY) => getDateCardSwipePreview({
                  deltaX, deltaY,
                  eligible: card.dataset.eligible === 'true',
                  selected: card.dataset.selected === 'true',
                  status: eventsByDate.get(day.date)?.status ?? null,
                }),
                onPreview(action, deltaX, ready) {
                  const label = action?.replaceAll('withdraw', 'withdraw proposal');
                  swipeCue.textContent = action ? (ready ? 'Release to ' : 'Swipe ' + (deltaX > 0 ? 'right' : 'left') + ' to ') + label : '';
                  if (action === 'withdraw') swipeCue.dataset.destructive = 'true';
                  else swipeCue.removeAttribute('data-destructive');
                },
                onCommit(action) { void submitRunEventAction(day.date, action, eventsByDate.get(day.date)); },
              });
              row.append(card);
              makeDayEventAction(row, day);
              return row;
            });
            weekDays.replaceChildren(...rows);
            restoreDayEventActionFocus(dayActionFocus);
            scheduledEffects.sync('date-card', scheduledCards);
            configureVoterNamesMarquee(weekDays);
            if (deepLinkFocusDate) focusTargetDate(deepLinkFocusDate);
            else focusPendingTargetDate();
          }
          function patchDay(patch) {
            const day = weekState?.days.find((currentDay) => currentDay.date === patch.date);
            if (day) {
              day.voteCount = patch.voteCount;
              day.voterNames = patch.voterNames;
              const selectedDates = new Set(weekState.currentUserSelectedDates);
              if (patch.selected) selectedDates.add(patch.date);
              else selectedDates.delete(patch.date);
              weekState.currentUserSelectedDates = [...selectedDates].sort();
              const row = weekDays.querySelector('.vote-day[data-date="' + patch.date + '"]');
              if (row) makeDayEventAction(row, day);
            }
            const result = patchVoteDay({ weekDays, patch, createVoterNamesRegion, configureVoterNamesMarquee });
            persistOfflineSnapshot();
            return result;
          }
          function createVoterNamesRegion(names) { return buildVoterNamesRegion(document, names); }
          async function toggleVote(date, selected) {
            const card = weekDays.querySelector('.vote-card[data-date="' + date + '"]');
            if (!card || card.disabled || card.getAttribute('aria-disabled') === 'true') return;
            card.disabled = true;
            card.setAttribute('aria-busy', 'true');
            message.textContent = '';
            try {
              const response = await fetch(roomApiPath('/api/votes/' + encodeURIComponent(date), '/votes/' + encodeURIComponent(date)), { method: 'PUT', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ selected }) });
              const result = await response.json();
              if (roomUnavailable || handleDeletedRoomResponse(response, result)) return false;
              if (response.status === 401) { redirectToLogin(); return; }
              if (!response.ok) { message.textContent = result.message; return; }
              patchDay(result);
              timelineController.patch(result);
            } catch {
              if (roomUnavailable) return false;
              message.textContent = 'บันทึกการเลือกไม่สำเร็จ / Could not save your selection.';
            } finally {
              card.disabled = false;
              card.removeAttribute('aria-busy');
            }
          }
          function focusTargetDate(date) {
            const row = weekDays.querySelector('.vote-day[data-date="' + date + '"]');
            const card = row?.querySelector('.vote-card');
            if (!row || !card) return false;
            if (protectedContent.hidden) { pendingTargetDate = date; return false; }
            const target = card.disabled ? row : card;
            if (target === row) row.tabIndex = -1;
            target.classList.add('is-deep-link-target');
            target.addEventListener('blur', () => target.classList.remove('is-deep-link-target'), { once: true });
            target.focus({ preventScroll: true });
            const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
            target.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
            return true;
          }
          function focusPendingTargetDate() {
            if (!pendingTargetDate) return;
            if (focusTargetDate(pendingTargetDate)) pendingTargetDate = null;
          }
          async function resetSelectedWeek() {
            if (!resetWeek || resetWeek.hidden || resetWeek.disabled) return;
            const monday = resetWeek.dataset.monday;
            const isoWeek = resetWeek.dataset.isoWeek;
            const isoWeekYear = resetWeek.dataset.isoWeekYear;
            const sunday = resetWeek.dataset.sunday;
            const confirmed = window.confirm('Irreversible: reset every vote for ISO week ' + isoWeek + ' (' + isoWeekYear + '), ' + monday + ' through ' + sunday + '. This deletes all seven days and cannot be undone.');
            if (!confirmed) return;
            resetWeek.disabled = true;
            message.textContent = '';
            try {
              const response = await fetch(roomApiPath('/api/admin/weeks/' + encodeURIComponent(monday) + '/votes', '/admin/weeks/' + encodeURIComponent(monday) + '/votes'), { method: 'DELETE', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ confirmation: true }) });
              if (response.status === 401) { redirectToLogin(); return; }
              const result = response.status === 204 ? null : await response.json();
              if (roomUnavailable || handleDeletedRoomResponse(response, result)) return;
              if (!response.ok) { message.textContent = result.message; return; }
              message.textContent = 'Votes reset for ISO week ' + isoWeek + ' (' + isoWeekYear + ').';
              await loadWeek(monday);
              await loadTimeline();
            } catch {
              if (roomUnavailable) return;
              message.textContent = 'รีเซ็ตไม่สำเร็จ / Could not reset votes.';
            } finally {
              resetWeek.disabled = resetWeek.hidden;
            }
          }
          async function loadWeek(monday) {
            const sequence = ++weekLoadSequence;
            message.textContent = '';
            try {
              const response = await fetch(roomApiPath('/api/weeks/' + encodeURIComponent(monday), '/weeks/' + encodeURIComponent(monday)), { cache: 'no-store' });
              const state = await response.json();
              if (sequence !== weekLoadSequence || roomUnavailable) return false;
              if (response.status === 401) { redirectToLogin(); return false; }
              if (handleDeletedRoomResponse(response, state)) return false;
              if (!response.ok) { message.textContent = state.message; return false; }
              if (state.roomId !== roomId) return false;
              renderWeek(state);
              persistOfflineSnapshot();
              return true;
            } catch {
              if (sequence === weekLoadSequence) message.textContent = 'โหลดสัปดาห์ไม่สำเร็จ / Could not load this week.';
              return false;
            }
          }
          function scheduleBangkokDayRefresh() {
            window.clearTimeout(rolloverTimer);
            rolloverTimer = window.setTimeout(async () => {
              await Promise.all([loadWeek(weekMonday), loadTimeline()]);
              scheduleBangkokDayRefresh();
            }, millisecondsUntilBangkokMidnight());
          }
          function loadSession(options = {}) {
            if (sessionCheckInFlight) {
              queuedSessionCheck = true;
              queuedPreserveContent ||= options.preserveContent === true;
              return;
            }
            sessionCheckInFlight = true;
            void performSessionCheck(options).finally(() => {
              sessionCheckInFlight = false;
              if (!queuedSessionCheck) return;
              const preserveContent = queuedPreserveContent;
              queuedSessionCheck = false;
              queuedPreserveContent = false;
              loadSession({ preserveContent });
            });
          }
          async function performSessionCheck({ preserveContent = false } = {}) {
            const currentCheck = ++sessionCheck;
            const keepContent = preserveContent && sessionReady && !protectedContent.hidden;
            guardProtectedContent({ preserveContent: keepContent, invalidateSessionCheck: false });
            reconnectStatus.hidden = false;
            reconnectStatus.textContent = 'Checking session and room access… / กำลังตรวจสอบเซสชันและสิทธิ์เข้าห้อง…';
            try {
              offlineScopeGeneration = await window.runTogetherPwa?.beginRoomScope(roomId);
              const response = await fetch('/api/session', { cache: 'no-store' });
              if (currentCheck !== sessionCheck) return;
              if (!response.ok) { redirectToLogin(); return; }
              const session = await response.json();
              if (currentCheck !== sessionCheck) return;
              csrfToken = session.csrfToken;
              isAdmin = session.role === 'admin';
              profileMenu?.destroy();
              profileMenu = mountProfileMenu(profileRoot, { displayName: session.displayName, role: session.role, returnTo: '/vote/' + roomId });
              profileMenu.setCsrfToken(csrfToken);
              const [weekReady, , roomReady] = await Promise.all([loadWeek(weekMonday), loadTimeline(), refreshRoomMetadata()]);
              if (currentCheck !== sessionCheck) return;
              if (!weekReady || !roomReady) {
                if (keepContent) guardProtectedContent();
                reconnectStatus.textContent = 'Room access could not be confirmed. Changes remain disabled. / ยืนยันสิทธิ์เข้าห้องไม่ได้ จึงปิดการแก้ไขไว้';
                return;
              }
              window.runTogetherPwa?.resumeOnline();
              sessionReady = true;
              persistOfflineSnapshot();
              protectedContent.inert = false;
              protectedContent.hidden = false;
              focusPendingTargetDate();
              reconnectStatus.hidden = true;
              subscribeToRoom();
              scheduleBangkokDayRefresh();
            } catch {
              if (currentCheck === sessionCheck) {
                reconnectStatus.textContent = 'Session could not be confirmed. Changes remain disabled. / ยืนยันเซสชันไม่ได้ จึงปิดการแก้ไขไว้';
                redirectToLogin();
              }
            }
          }
          previousWeek.addEventListener('click', () => loadWeek(previousWeek.dataset.monday));
          currentWeekButton.addEventListener('click', () => loadWeek(currentWeekMonday));
          nextWeek.addEventListener('click', () => { if (!nextWeek.disabled) loadWeek(nextWeek.dataset.monday); });
          resetWeek?.addEventListener('click', resetSelectedWeek);


          const socket = window.io({ transports: ['websocket'] });
          const socketRepair = createSocketRepairController({ loadWeek: () => loadWeek(weekMonday), patchDay });
          socket.on('vote:changed', (patch) => { if (roomUnavailable || patch.roomId !== roomId) return; socketRepair.handlePatch(patch); timelineController.patch(patch); });
          socket.on('event:changed', ({ roomId: changedRoomId, date }) => {
            if (roomUnavailable || changedRoomId !== roomId) return;
            if (weekState?.days.some((day) => day.date === date)) void loadWeek(weekMonday);
            void loadTimeline();
          });
          socket.on('rooms:summary-state', ({ rooms }) => { if (Array.isArray(rooms)) applyRoomMetadata(rooms.find((room) => room?.id === roomId)); });
          socket.on('rooms:summary-changed', ({ room }) => { applyRoomMetadata(room); });
          socket.on('week:reset', ({ roomId: changedRoomId, monday }) => { if (roomUnavailable || changedRoomId !== roomId) return; if (monday === weekMonday) loadWeek(weekMonday); loadTimeline(); });
          socket.on('room:deleted', ({ roomId: deletedRoomId }) => { if (deletedRoomId === roomId) exitDeletedRoom(); });
          function subscribeToRoom(afterSubscribe) {
            if (roomUnavailable || !sessionReady || !socket.connected) return;
            socket.emit('room:subscribe', { roomId }, (result) => {
              if (roomUnavailable) return;
              if (result?.code === 'ROOM_NOT_FOUND') { exitDeletedRoom(); return; }
              if (!result?.ok || result.roomId !== roomId) { message.textContent = 'Room access changed. Re-enter the room.'; return; }
              afterSubscribe?.();
            });
          }
          socket.on('connect', () => {
            if (roomUnavailable || !sessionReady) return;
            subscribeToRoom(() => { void socketRepair.handleConnect(); void loadTimeline(); void refreshRoomMetadata(); });
          });
          socket.on('auth:revoked', redirectToLogin);
          socket.on('connect_error', (error) => { if (error.message === 'unauthenticated') redirectToLogin(); });
          window.addEventListener('pageshow', loadSession);
          window.addEventListener('run-together:online', () => loadSession({ preserveContent: true }));
          window.addEventListener('pagehide', guardProtectedContent);
`,
      }));
    });

    app.put('/api/account/pin', async (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        await auth.changePin(session, request.body);
        response.status(204).end();
      } catch (error) {
        sendError(response, error);
      }
    });

    app.post('/api/auth/logout', (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      const session = auth.requireSession(request, response);
      if (!session) return;
      try {
        auth.assertCsrf(request, session);
        auth.logout(session, response);
        response.status(204).end();
      } catch (error) {
        sendError(response, error);
      }
    });
  }

  app.use((error, _request, response, _next) => {
    if (error?.type === 'entity.parse.failed' || error instanceof SyntaxError) {
      return response.status(400).json({ code: 'INVALID_REQUEST', message: 'ข้อมูลไม่ถูกต้อง / The submitted information is invalid.' });
    }
    return response.status(500).json({ code: 'SERVER_ERROR', message: 'เกิดข้อผิดพลาด กรุณาลองใหม่ / Something went wrong; please try again.' });
  });

  app.auth = auth;
  app.database = database;
  return app;
}

export default createApp();

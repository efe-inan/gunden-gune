import test from 'node:test';
import assert from 'node:assert/strict';
import { installBrowserMock } from './helpers/browserMock.js';
import { storage } from '../src/utils/storage.js';
import {
  isSupabaseConfigured,
  signInWithEmail,
  signOut,
  decideSyncDirection,
  handleInitialAuth,
  reconcileUserState,
} from '../src/utils/supabase.js';

test('isSupabaseConfigured evaluates boolean flag safely', () => {
  assert.equal(typeof isSupabaseConfigured, 'boolean');
});

test('signInWithEmail and signOut safely handle unconfigured or client calls without throwing', async () => {
  const signResult = await signInWithEmail('test@example.com', '#today', { pending_state: { dummy: true } });
  assert.ok(signResult, 'Expected result object');

  const outResult = await signOut();
  assert.ok(outResult, 'Expected signOut result object');
});

test('handleInitialAuth handles unconfigured or empty storage safely without throwing', async () => {
  const mockStorage = {
    getState: () => ({ auth: { isAuthenticated: false } }),
    updateState: () => {},
    importDataJSON: () => ({ ok: true }),
  };
  const result = await handleInitialAuth(mockStorage);
  assert.equal(result, null);
});

function makeState({ onboarded = true, completed = [], lastActionDate = null } = {}) {
  return {
    profile: { onboardingCompleted: onboarded, selectedAreaId: 'finans' },
    journey: { currentDay: Math.max(1, completed.length || 1), completedDays: completed, lastActionDate },
  };
}

test('decideSyncDirection pushes local progress when cloud has no row or no onboarded journey', () => {
  const local = makeState({ completed: [1, 2] });
  assert.equal(decideSyncDirection(local, null), 'push');
  assert.equal(decideSyncDirection(local, { state: {} }), 'push');
  assert.equal(decideSyncDirection(local, { state: makeState({ onboarded: false }) }), 'push');
});

test('decideSyncDirection does nothing when neither side has an onboarded journey', () => {
  const freshLocal = makeState({ onboarded: false });
  assert.equal(decideSyncDirection(freshLocal, null), 'none');
  assert.equal(decideSyncDirection(freshLocal, { state: makeState({ onboarded: false }) }), 'none');
});

test('decideSyncDirection pulls cloud journey onto a fresh device', () => {
  const freshLocal = makeState({ onboarded: false });
  const cloud = { state: makeState({ completed: [1, 2, 3] }) };
  assert.equal(decideSyncDirection(freshLocal, cloud), 'pull');
});

test('decideSyncDirection keeps the side with more completed days, then the more recent action', () => {
  const localAhead = makeState({ completed: [1, 2, 3, 4], lastActionDate: '2026-11-01T10:00:00.000Z' });
  const cloudBehind = { state: makeState({ completed: [1, 2], lastActionDate: '2026-11-02T10:00:00.000Z' }) };
  assert.equal(decideSyncDirection(localAhead, cloudBehind), 'push');

  const localBehind = makeState({ completed: [1], lastActionDate: '2026-11-02T10:00:00.000Z' });
  const cloudAhead = { state: makeState({ completed: [1, 2, 3], lastActionDate: '2026-11-01T10:00:00.000Z' }) };
  assert.equal(decideSyncDirection(localBehind, cloudAhead), 'pull');

  const localOlder = makeState({ completed: [1, 2], lastActionDate: '2026-11-01T10:00:00.000Z' });
  const cloudNewer = { state: makeState({ completed: [1, 2], lastActionDate: '2026-11-02T10:00:00.000Z' }) };
  assert.equal(decideSyncDirection(localOlder, cloudNewer), 'pull');
  assert.equal(decideSyncDirection(cloudNewer.state, { state: localOlder }), 'push');
});

test('reconcileUserState aborts without overwriting cloud on read error and isolates foreign local ownerUserId', async () => {
  installBrowserMock();
  storage.resetAll();

  let upserts = [];
  const errorClient = {
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({ data: null, error: new Error('503 Unavailable') }),
              };
            },
          };
        },
        upsert: async (payload) => {
          upserts.push(payload);
          return { error: null };
        },
      };
    },
  };

  const errRes = await reconcileUserState(
    { id: 'user-a', email: 'a@example.com' },
    storage,
    () => {},
    { client: errorClient }
  );
  assert.equal(errRes.ok, false);
  assert.equal(upserts.length, 0, 'Must never upsert when cloud fetch errors');

  // Simulate User A local data left in storage, then User B logs in on same browser
  storage.updateState(s => ({
    ...s,
    auth: { isAuthenticated: false, user: null, ownerUserId: 'user-a' },
    profile: { ...s.profile, name: 'User A Secret', onboardingCompleted: true },
    journey: { ...s.journey, currentDay: 5, completedDays: [1, 2, 3, 4] },
  }));

  upserts = [];
  const emptyUserBClient = {
    from() {
      return {
        select() {
          return {
            eq() {
              return {
                maybeSingle: async () => ({ data: null, error: null }),
              };
            },
          };
        },
        upsert: async (payload) => {
          upserts.push(payload);
          return { error: null };
        },
      };
    },
  };

  const bRes = await reconcileUserState(
    { id: 'user-b', email: 'b@example.com' },
    storage,
    () => {},
    { client: emptyUserBClient }
  );
  assert.equal(bRes.ok, true);
  assert.equal(bRes.direction, 'foreign-isolated');
  assert.equal(upserts.length, 0, 'Foreign local state must never be pushed to another user account');
  assert.equal(storage.getState().profile.onboardingCompleted, false);
  assert.equal(storage.getState().auth.ownerUserId, 'user-b');
});

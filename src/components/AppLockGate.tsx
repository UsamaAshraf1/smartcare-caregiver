/**
 * App lock (decision 23 Dec): the app shows patients' medical details, so
 * opening it needs the phone's own fingerprint, face or screen-lock PIN.
 *
 * - On by default. The caregiver can switch it off in Profile ("App lock").
 * - Locks when the app is opened, and when it comes back after more than
 *   LOCK_AFTER_MS in the background.
 * - Uses the phone's own lock (no separate app PIN to forget). If the phone
 *   has no screen lock at all, the app cannot lock; Profile says so.
 * - "Sign out" on the lock screen is the way out if unlocking fails.
 * - Not on the web build (no fingerprint there).
 */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Image, Platform, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import { Screen, PrimaryButton, OutlineButton } from './ui';
import { colors, t } from '../theme';
import { useSession } from '../state/session';

const STORAGE_KEY = 'app_lock_enabled_v1';
export const LOCK_AFTER_MS = 2 * 60_000;

type Availability = 'ready' | 'no_screen_lock' | 'unsupported';

type AppLockContextValue = {
  enabled: boolean;
  availability: Availability;
  setEnabled: (on: boolean) => Promise<{ error?: string }>;
};

const AppLockContext = createContext<AppLockContextValue>({ enabled: false, availability: 'unsupported', setEnabled: async () => ({}) });
export const useAppLock = () => useContext(AppLockContext);

async function checkAvailability(): Promise<Availability> {
  if (Platform.OS === 'web') return 'unsupported';
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level === LocalAuthentication.SecurityLevel.NONE ? 'no_screen_lock' : 'ready';
  } catch {
    return 'unsupported';
  }
}

async function authenticate(promptMessage: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const result = await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: 'Cancel', disableDeviceFallback: false });
    if (result.success) return { ok: true };
    return { ok: false, error: result.error === 'user_cancel' || result.error === 'system_cancel' ? undefined : 'Could not confirm it’s you. Try again.' };
  } catch {
    return { ok: false, error: 'Could not confirm it’s you. Try again.' };
  }
}

export function AppLockGate({ children }: { children: React.ReactNode }) {
  const { checking, signedIn, signOut } = useSession();
  const [enabled, setEnabledState] = useState(true);
  const [availability, setAvailability] = useState<Availability>('unsupported');
  const [loaded, setLoaded] = useState(Platform.OS === 'web');
  const [locked, setLocked] = useState(Platform.OS !== 'web');
  const [error, setError] = useState<string | null>(null);
  const backgroundSince = useRef<number | null>(null);
  const prompting = useRef(false);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    (async () => {
      const [stored, avail] = await Promise.all([AsyncStorage.getItem(STORAGE_KEY).catch(() => null), checkAvailability()]);
      setEnabledState(stored !== 'off');
      setAvailability(avail);
      setLoaded(true);
    })();
  }, []);

  const active = loaded && enabled && availability === 'ready' && signedIn;

  // Typing the password is proof enough: a sign-in made on the sign-in
  // screen unlocks. Only a sign-in restored when the app opens is locked.
  const startupDone = useRef(false);
  const wasSignedIn = useRef(signedIn);
  useEffect(() => {
    if (checking) return;
    if (startupDone.current && signedIn && !wasSignedIn.current) setLocked(false);
    startupDone.current = true;
    wasSignedIn.current = signedIn;
  }, [checking, signedIn]);

  const unlock = useCallback(async () => {
    if (prompting.current) return;
    prompting.current = true;
    setError(null);
    const res = await authenticate('Unlock SmartCare Caregiver');
    prompting.current = false;
    if (res.ok) setLocked(false);
    else if (res.error) setError(res.error);
  }, []);

  // Lock again after time in the background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') backgroundSince.current = Date.now();
      if (state === 'active' && backgroundSince.current != null) {
        if (Date.now() - backgroundSince.current > LOCK_AFTER_MS) setLocked(true);
        backgroundSince.current = null;
      }
    });
    return () => sub.remove();
  }, []);

  // Ask straight away when locked, rather than waiting for a tap.
  useEffect(() => {
    if (active && locked) void unlock();
  }, [active, locked, unlock]);

  const setEnabled = useCallback(
    async (on: boolean) => {
      if (on && availability !== 'ready') return { error: 'Set a screen lock (PIN, pattern, fingerprint or face) on your phone first.' };
      // Switching it off needs the same proof as unlocking.
      if (!on && availability === 'ready') {
        const res = await authenticate('Confirm to switch off app lock');
        if (!res.ok) return { error: res.error ?? 'App lock is still on.' };
      }
      await AsyncStorage.setItem(STORAGE_KEY, on ? 'on' : 'off').catch(() => {});
      setEnabledState(on);
      return {};
    },
    [availability],
  );

  if (!loaded) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  return (
    <AppLockContext.Provider value={{ enabled, availability, setEnabled }}>
      {active && locked ? (
        <Screen>
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 18 }}>
            <Image source={require('../../assets/logo-mark.png')} style={{ width: 56, height: 56 }} resizeMode="contain" />
            <Text style={t(20, 800)}>SmartCare is locked</Text>
            <Text style={[t(13, 400, colors.textMuted), { textAlign: 'center' }]}>
              Patient details are protected. Unlock with your fingerprint, face or phone PIN.
            </Text>
            {!!error && <Text style={[t(12.5, 600, colors.dangerDark), { textAlign: 'center' }]}>{error}</Text>}
            <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 6 }}>
              <PrimaryButton label="Unlock" onPress={unlock} />
              <OutlineButton label="Sign out" onPress={signOut} color={colors.dangerDark} borderColor={colors.dangerBorder} />
            </View>
          </View>
        </Screen>
      ) : (
        children
      )}
    </AppLockContext.Provider>
  );
}

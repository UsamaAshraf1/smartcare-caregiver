/**
 * In-house crash reporting (decision 23 Dec: reports stay in our own Azure
 * database in UAE North; no third-party service). Errors go to
 * report_app_error() (backend migration 062), which strips e-mail
 * addresses, phone numbers, ids and tokens again on the server and limits
 * how many one user can send. Platform admins read them in the console
 * ("App errors").
 *
 * What is caught: render errors (ErrorBoundary), and any uncaught
 * JavaScript error or rejected promise (global handlers below). Native-level
 * crashes that kill the app before JavaScript runs are not caught.
 *
 * Never throws and never blocks the app: reporting is best-effort.
 */
import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { supabase } from './supabase';

const APP_VERSION = Constants.expoConfig?.version ?? 'unknown';
const sentRecently = new Map<string, number>();
let currentScreen: string | undefined;

/** Called on navigation changes, so a report says which screen it came from. */
export function setCurrentScreen(name: string | undefined) {
  currentScreen = name;
}

/** Removes the obvious personal data on the phone too, before anything is sent. */
export function scrub(text: string | undefined | null, max: number): string {
  return String(text ?? '')
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, '[id]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?/g, '[token]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '[number]')
    .slice(0, max);
}

export function reportError(error: unknown, context?: string) {
  try {
    const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : JSON.stringify(error));
    const message = scrub(`${context ? `[${context}] ` : ''}${err.name}: ${err.message}`, 500);
    // The same error from the same screen at most once every 10 minutes.
    const key = `${currentScreen}|${message}`;
    const now = Date.now();
    if ((sentRecently.get(key) ?? 0) > now - 10 * 60_000) return;
    sentRecently.set(key, now);
    supabase
      .rpc('report_app_error', {
        p_app: 'caregiver',
        p_message: message,
        p_stack: scrub(err.stack, 4000) || null,
        p_screen: currentScreen ?? null,
        p_app_version: APP_VERSION,
        p_platform: `${Platform.OS} ${String(Platform.Version ?? '')}`.trim(),
      })
      .then(
        () => {},
        () => {},
      );
  } catch {
    // reporting must never break the app
  }
}

let installed = false;

/** Catches uncaught JavaScript errors and unhandled promise rejections, then lets the default handling continue. */
export function installGlobalErrorReporting() {
  if (installed) return;
  installed = true;
  const g = globalThis as unknown as {
    ErrorUtils?: { getGlobalHandler: () => (e: unknown, fatal?: boolean) => void; setGlobalHandler: (h: (e: unknown, fatal?: boolean) => void) => void };
    addEventListener?: (type: string, cb: (ev: { reason?: unknown; error?: unknown }) => void) => void;
  };
  if (g.ErrorUtils) {
    const previous = g.ErrorUtils.getGlobalHandler();
    g.ErrorUtils.setGlobalHandler((e, fatal) => {
      reportError(e, fatal ? 'fatal' : 'uncaught');
      previous(e, fatal);
    });
  }
  if (Platform.OS === 'web' && typeof g.addEventListener === 'function') {
    g.addEventListener('error', (ev) => reportError(ev.error ?? 'Unknown error', 'uncaught'));
    g.addEventListener('unhandledrejection', (ev) => reportError(ev.reason ?? 'Unhandled rejection', 'unhandled promise'));
  } else {
    // React Native: Hermes reports unhandled rejections through this tracker.
    const tracking = (globalThis as unknown as { HermesInternal?: { enablePromiseRejectionTracker?: (o: object) => void } }).HermesInternal;
    tracking?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id: number, rejection: unknown) => reportError(rejection, 'unhandled promise'),
      onHandled: () => {},
    });
  }
}

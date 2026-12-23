/**
 * One visit's detail + status actions. Seeds its state directly from
 * `route.params.visit` — the exact object QueueScreen already had from
 * `my_caregiver_queue()` — rather than re-fetching the visit by id from
 * `home_care_visits` itself. That re-fetch (a plain `select('*').eq('id',
 * ...)`) was coming back as a PostgREST 500 against the shared dev
 * sandbox, which is exactly why this screen used to render blank: the
 * fetch failed, `visit` stayed null forever, and there was nothing to
 * show. Since the caller already has the full row, there was never a
 * reason to ask the network for it again. If a future entry point (a
 * deep link, say) only has a visit id, `fetchHomeCareVisit` in
 * state/homecare.tsx is still there as a documented fallback — fix
 * whatever's throwing server-side first.
 *
 * While the visit is en_route this screen watches the device's foreground
 * location (no background tracking — deferred) and sends it with
 * report_visit_location() (infra migration 061), on each new reading and on
 * a timer, for the patient's tracking screen to read with
 * get_visit_location(). The timing comes from the admin console
 * (home_care_tracking_settings). Supabase Realtime is not used: it can't
 * finish its set-up on Azure's managed PostgreSQL.
 *
 * Patient/dependent identity and medical basics come from
 * `get_home_care_patient_info` (spec §6, 2026-09-16 revision) — one call,
 * fetched only while the visit is in an active lifecycle state
 * (matched/en_route/in_progress), matching the RPC's own server-side
 * scoping: access lapses once a visit is completed or cancelled, by
 * design, not a bug to work around.
 *
 * The in-progress visit note is saved on the device as it's typed
 * (lib/visitNotesDraft.ts) and restored if the caregiver leaves and comes
 * back — the server only receives it with "Complete visit", since there's
 * no backend call that saves notes on their own. The same screen also
 * serves Past visits: a finished visit shows its note, rating, recorded
 * vitals or cancellation reason read-only, with no actions.
 *
 * Directions (matched / en_route): a map of the caregiver's position and the
 * patient's pinned destination (infra migration 036), the same rough
 * distance/ETA the patient sees, and hand-off buttons to Google Maps / Waze /
 * Apple Maps. Location sharing is foreground-only (background tracking is
 * descoped), so the card says plainly that it pauses in another app. The
 * routed road shape/ETA the patient side computes (migration 037) is picked
 * up by re-reading the queue every 30s while en route, and shown only when
 * it's fresh.
 *
 * One visit at a time: while another of the caregiver's visits is en route
 * or in progress, a matched visit can't be started — the screen says which
 * visit is in process and offers to open it instead, and the check runs
 * again at the moment "Start heading out" is tapped.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, TextInput, Linking } from 'react-native';
import * as Location from 'expo-location';
import { Card, Chip, PrimaryButton, OutlineButton, InlineButton, Screen, ScreenHeader, Note, Avatar, Tag } from '../../components/ui';
import { Pulse } from '../../components/motion';
import { Icon } from '../../components/Icon';
import { updateHomeCareVisitStatus, cancelHomeCareVisit, fetchPatientInfo, fetchHomeCareServices, fetchMyCaregiverQueue, findOtherInProcessVisit, visitDestination, HomeCareService, HomeCareVisit, PatientInfo, PAYMENT_STATUS_LABEL } from '../../state/homecare';
import { fetchTrackingSettings, reportVisitLocation, LocationPing } from '../../lib/visitLocation';
import { loadNotesDraft, saveNotesDraft, clearNotesDraft } from '../../lib/visitNotesDraft';
import { formatDistanceEta, haversineKm } from '../../lib/eta';
import { decodePolyline } from '../../lib/polyline';
import { navApps, openNavigation } from '../../lib/navigation';
import { VisitMap, mapsAvailable } from '../../components/VisitMap';
import { VitalsEntryCard } from '../../components/VitalsEntryCard';
import { fetchVisitVitals, VisitVitals } from '../../state/vitals';
import { showAlert } from '../../components/AppAlert';
import { tapHaptic, successHaptic, warningHaptic } from '../../lib/haptics';
import { colors, radius, t } from '../../theme';
import type { ScreenProps } from '../../navigation/types';

const NEXT_STATUS: Partial<Record<HomeCareVisit['status'], { next: 'en_route' | 'in_progress' | 'completed'; label: string }>> = {
  matched: { next: 'en_route', label: 'Start heading out' },
  en_route: { next: 'in_progress', label: "I've arrived" },
  in_progress: { next: 'completed', label: 'Complete visit' },
};

/** The visit lifecycle, drawn as a connected row of steps that fill in as the caregiver advances — a quick visual read on where things stand. */
const STEPS: { key: HomeCareVisit['status']; label: string }[] = [
  { key: 'matched', label: 'Matched' },
  { key: 'en_route', label: 'En route' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'completed', label: 'Done' },
];

function StatusStepper({ status }: { status: HomeCareVisit['status'] }) {
  const activeIndex = STEPS.findIndex((s) => s.key === status);
  if (activeIndex === -1) return null; // cancelled — no stepper to show
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
      {STEPS.map((step, i) => {
        const done = i < activeIndex || (status === 'completed' && i <= activeIndex);
        const current = i === activeIndex && status !== 'completed';
        const filled = done || current;
        return (
          <React.Fragment key={step.key}>
            <View style={{ alignItems: 'center', width: 56 }}>
              <View
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 11,
                  backgroundColor: filled ? colors.primary : colors.fill,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {done ? (
                  <Icon name="check" size={11} color="#FFFFFF" strokeWidth={3} />
                ) : (
                  <Text style={t(10, 800, current ? '#FFFFFF' : colors.textFaint)}>{i + 1}</Text>
                )}
              </View>
              <Text style={[t(9.5, 700, filled ? colors.textBody : colors.textFaint), { marginTop: 4, textAlign: 'center' }]}>{step.label}</Text>
            </View>
            {i < STEPS.length - 1 && <View style={{ flex: 1, height: 2, backgroundColor: i < activeIndex ? colors.primary : colors.border, marginTop: 10 }} />}
          </React.Fragment>
        );
      })}
    </View>
  );
}

const CANCEL_REASONS = ["Can't make it in time", 'Emergency', 'Patient asked to cancel', "Can't reach the patient", 'Other'];

function initialsOf(first: string | null, last: string | null) {
  return [first?.[0], last?.[0]].filter(Boolean).join('').toUpperCase() || '?';
}

export default function VisitDetailScreen({ navigation, route }: ScreenProps<'VisitDetail'>) {
  const [visit, setVisit] = useState<HomeCareVisit>(route.params.visit);
  const [patientInfo, setPatientInfo] = useState<PatientInfo | null>(null);
  const [service, setService] = useState<HomeCareService | null>(null);
  const [busy, setBusy] = useState(false);
  const [locationOn, setLocationOn] = useState(false);
  // null until the first position has been sent; false when the last send failed (not reaching the patient)
  const [sharing, setSharing] = useState<boolean | null>(null);
  const [locationDenied, setLocationDenied] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState<string | null>(null);
  const [cancelOther, setCancelOther] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [myPosition, setMyPosition] = useState<{ latitude: number; longitude: number } | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const [pastVitals, setPastVitals] = useState<VisitVitals[]>([]);
  const [otherInProcess, setOtherInProcess] = useState<HomeCareVisit | null>(null);
  const typedRef = useRef(false);
  const watchRef = useRef<Location.LocationSubscription | null>(null);
  const sendTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastPingRef = useRef<LocationPing | null>(null);
  const sendingRef = useRef(false);

  /**
   * Stops the location watcher and the send timer. Wrapped in
   * try/catch because both are calls into native/socket objects — the exact
   * crash this once caused: tapping "I've arrived" tears these down from a
   * useEffect with no error boundary anywhere in the app, so a native throw
   * here (e.g. `.remove()` on a subscription the OS already tore down) had
   * nowhere to go but a hard crash instead of a caught, logged no-op.
   */
  const stopLocationTracking = () => {
    try {
      watchRef.current?.remove();
    } catch (e) {
      console.warn('[visit-detail] failed to stop location watch:', e);
    }
    watchRef.current = null;
    if (sendTimerRef.current) clearInterval(sendTimerRef.current);
    sendTimerRef.current = null;
    lastPingRef.current = null;
  };

  /**
   * Sends the latest known position. Runs on every new GPS reading AND on a
   * timer (the console's caregiver_send_seconds), so the patient keeps getting
   * fresh updates while the caregiver stands still: the phone only reports a
   * new reading after moving caregiver_send_metres.
   */
  const sendLatest = async (visitId: string) => {
    const ping = lastPingRef.current;
    if (!ping || sendingRef.current) return;
    sendingRef.current = true;
    const res = await reportVisitLocation(visitId, ping);
    sendingRef.current = false;
    if (res.error) {
      setSharing(false);
      return;
    }
    if (res.reason === 'not_en_route') {
      // The visit moved on (arrived or cancelled elsewhere): stop sending.
      if (sendTimerRef.current) clearInterval(sendTimerRef.current);
      sendTimerRef.current = null;
      return;
    }
    setSharing(true); // accepted, or skipped as too soon after the last one
  };

  const activeLifecycle = visit.status === 'matched' || visit.status === 'en_route' || visit.status === 'in_progress';

  useEffect(() => {
    if (!activeLifecycle) {
      setPatientInfo(null);
      return;
    }
    fetchPatientInfo(visit.id).then(setPatientInfo);
    // Re-fetches on every status change within the active lifecycle too —
    // harmless (same RPC, same visit id) and means this doesn't need its
    // own separate "did I already load this" tracking.
  }, [visit.id, activeLifecycle]);

  useEffect(() => {
    if (visit.status !== 'in_progress') return;
    loadNotesDraft(visit.id).then((draft) => {
      // Only if the caregiver hasn't started typing in the meantime, and the
      // draft actually adds something over what the server already has.
      if (draft == null || typedRef.current || draft === (visit.notes ?? '')) return;
      setVisit((v) => ({ ...v, notes: draft }));
      setDraftRestored(true);
    });
    // Mount-only: a draft only ever exists for a visit that was in_progress
    // when the caregiver last left this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Vitals are recorded only while in progress (RLS insert rule), but they're
  // a permanent record of the visit — show them once it's completed too.
  useEffect(() => {
    if (visit.status !== 'completed') return;
    fetchVisitVitals(visit.id).then(setPastVitals);
  }, [visit.status, visit.id]);

  useEffect(() => {
    if (visit.status !== 'matched') {
      setOtherInProcess(null);
      return;
    }
    let cancelled = false;
    findOtherInProcessVisit(visit.id).then((other) => {
      if (!cancelled) setOtherInProcess(other);
    });
    return () => {
      cancelled = true;
    };
  }, [visit.status, visit.id]);

  const openOtherVisit = (other: HomeCareVisit) => {
    tapHaptic();
    navigation.replace('VisitDetail', { visit: other });
  };

  const onNotesChange = (text: string) => {
    typedRef.current = true;
    setVisit((v) => ({ ...v, notes: text }));
    saveNotesDraft(visit.id, text);
  };

  useEffect(() => {
    fetchHomeCareServices().then((catalog) => setService(catalog[visit.service_id] ?? null));
  }, [visit.service_id]);

  useEffect(() => {
    return () => stopLocationTracking();
  }, []);

  useEffect(() => {
    if (visit.status !== 'en_route') {
      stopLocationTracking();
      setLocationOn(false);
      setSharing(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        setLocationDenied(status !== 'granted');
        if (status !== 'granted') return;
        setSharing(null);
        const timing = await fetchTrackingSettings();
        if (cancelled) return;
        const subscription = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.Balanced, timeInterval: timing.caregiver_send_seconds * 1000, distanceInterval: timing.caregiver_send_metres },
          (position) => {
            lastPingRef.current = { lat: position.coords.latitude, lng: position.coords.longitude, ts: position.timestamp, accuracy: position.coords.accuracy };
            setMyPosition({ latitude: position.coords.latitude, longitude: position.coords.longitude });
            sendLatest(visit.id);
          },
        );
        // The status could have flipped away from en_route while the
        // awaits above were in flight — stopLocationTracking() would then
        // already have run once (against null refs, harmlessly) before
        // this subscription even existed. Don't resurrect it: tear it down
        // immediately instead of stashing it in the ref.
        if (cancelled) {
          subscription.remove();
          return;
        }
        watchRef.current = subscription;
        sendTimerRef.current = setInterval(() => sendLatest(visit.id), timing.caregiver_send_seconds * 1000);
        setLocationOn(true);
      } catch (e) {
        console.warn('[visit-detail] failed to start location tracking:', e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visit.status, visit.id]);

  // Picks up the routed ETA/road shape the patient's tracking screen writes
  // (migration 037) — only the route fields, so nothing typed here is lost.
  useEffect(() => {
    if (visit.status !== 'en_route') return;
    const refresh = async () => {
      const latest = (await fetchMyCaregiverQueue()).find((v) => v.id === visit.id);
      if (!latest) return;
      setVisit((v) => ({
        ...v,
        route_eta_minutes: latest.route_eta_minutes,
        route_polyline: latest.route_polyline,
        route_updated_at: latest.route_updated_at,
      }));
    };
    refresh();
    const interval = setInterval(refresh, 30000);
    return () => clearInterval(interval);
  }, [visit.status, visit.id]);

  // Memoized so the map sees a stable coordinate between re-renders.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const destination = useMemo(() => visitDestination(visit), [visit.dest_lat, visit.dest_lng]);
  const routeFresh = !!visit.route_updated_at && Date.now() - new Date(visit.route_updated_at).getTime() < 3 * 60 * 1000;
  const roadRoute = useMemo(() => (routeFresh && visit.route_polyline ? decodePolyline(visit.route_polyline) : null), [routeFresh, visit.route_polyline]);
  const distanceLine =
    visit.status !== 'en_route'
      ? null
      : routeFresh && visit.route_eta_minutes != null
      ? `About ${visit.route_eta_minutes} min by road`
      : destination && myPosition
      ? formatDistanceEta(
          haversineKm({ lat: myPosition.latitude, lng: myPosition.longitude }, { lat: destination.latitude, lng: destination.longitude }),
          !!visit.dest_approx,
        )
      : null;

  const onNavigate = (app: Parameters<typeof openNavigation>[0]) => {
    tapHaptic();
    openNavigation(app, destination, visit.address).catch(() => showAlert('Could not open navigation', undefined));
  };

  const step = NEXT_STATUS[visit.status];

  /**
   * Location permission is checked BEFORE the visit goes en route: the
   * status change tells the patient "your caregiver is on the way", so it
   * must not happen while the phone can't share where the caregiver is.
   */
  const ensureLocationPermission = async (): Promise<boolean> => {
    try {
      const current = await Location.getForegroundPermissionsAsync();
      if (current.status === 'granted') return true;
      if (current.canAskAgain === false) return false;
      const asked = await Location.requestForegroundPermissionsAsync();
      return asked.status === 'granted';
    } catch (e) {
      console.warn('[visit-detail] location permission check failed:', e);
      return false;
    }
  };

  const openSettings = () => {
    Linking.openSettings().catch(() => showAlert('Open your phone settings', 'Go to Settings → Apps → SmartCare Caregiver → Location and allow it.'));
  };

  const onAdvance = async () => {
    if (!step) return;
    tapHaptic();
    setBusy(true);
    if (step.next === 'en_route' && !(await ensureLocationPermission())) {
      setBusy(false);
      setLocationDenied(true);
      warningHaptic();
      showAlert(
        'Allow location to head out',
        "The patient sees you're on the way only while your location is shared. Allow location for SmartCare Caregiver, then tap Start heading out again. The visit hasn't changed.",
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Open settings', onPress: openSettings },
        ],
      );
      return;
    }
    if (step.next === 'en_route') {
      // Fresh check at the moment of starting — the screen's own copy may be
      // stale (another visit started on a second device, say).
      const other = await findOtherInProcessVisit(visit.id);
      if (other) {
        setBusy(false);
        setOtherInProcess(other);
        warningHaptic();
        showAlert('You already have a visit in progress', `Complete or cancel your visit at ${other.address} before starting this one.`, [
          { text: 'OK', style: 'cancel' },
          { text: 'Open current visit', onPress: () => openOtherVisit(other) },
        ]);
        return;
      }
    }
    const { visit: updated, error } = await updateHomeCareVisitStatus(visit.id, step.next, visit.notes);
    setBusy(false);
    if (error || !updated) {
      warningHaptic();
      showAlert('Could not update visit', error ?? 'Please try again.');
      return;
    }
    successHaptic();
    setVisit(updated);
    if (updated.status === 'completed') {
      clearNotesDraft(visit.id);
      navigation.goBack();
    }
  };

  const onCancel = () => {
    tapHaptic();
    setCancelOpen(true);
  };

  /** The reason goes to the server (cancel_home_care_visit's p_reason) and is shown to the patient's side. */
  const finalReason = cancelReason === 'Other' ? cancelOther.trim() : cancelReason;
  const onConfirmCancel = async () => {
    if (!finalReason) {
      warningHaptic();
      showAlert('Choose a reason', cancelReason === 'Other' ? 'Write a short reason for the patient.' : 'Pick why you are cancelling.');
      return;
    }
    tapHaptic();
    setCancelling(true);
    const { error } = await cancelHomeCareVisit(visit.id, finalReason);
    setCancelling(false);
    if (error) {
      warningHaptic();
      showAlert('Could not cancel', error);
      return;
    }
    successHaptic();
    clearNotesDraft(visit.id);
    navigation.goBack();
  };

  const onCall = () => {
    if (patientInfo?.phone) Linking.openURL(`tel:${patientInfo.phone}`).catch(() => showAlert('Could not open phone app', undefined));
  };
  const onEmail = () => {
    if (patientInfo?.email) Linking.openURL(`mailto:${patientInfo.email}`).catch(() => showAlert('Could not open email app', undefined));
  };

  const hasDependent = !!patientInfo?.dependent_first_name;
  const visiteeName = hasDependent
    ? `${patientInfo?.dependent_first_name} ${patientInfo?.dependent_last_name ?? ''}`.trim()
    : patientInfo
    ? `${patientInfo.first_name} ${patientInfo.last_name}`
    : null;

  return (
    <Screen>
      <ScreenHeader title="Visit" subtitle={visit.status.replace('_', ' ')} onBack={navigation.goBack} />
      <ScrollView contentContainerStyle={{ paddingTop: 16, paddingHorizontal: 22, paddingBottom: 24, gap: 14 }} showsVerticalScrollIndicator={false}>
        <Card style={{ gap: 12 }}>
          <StatusStepper status={visit.status} />
          <View style={{ height: 1, backgroundColor: colors.border }} />
          {!!service && (
            <View style={{ gap: 2 }}>
              <Text style={t(12, 800, colors.primary)}>{`${service.name} · ${service.duration_minutes} min`}</Text>
              {!!service.detail && <Text style={t(12, 400, colors.textMuted)}>{service.detail}</Text>}
            </View>
          )}
          <Text style={t(15, 800)}>{visit.address}</Text>
          {!!visit.address_note && <Text style={t(12.5, 400, colors.textMuted)}>{visit.address_note}</Text>}
          <Text style={t(12.5, 400, colors.textMuted)}>
            {new Date(visit.scheduled_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={t(13, 700, colors.primary)}>{`AED ${visit.fee_aed ?? '—'}`}</Text>
            {visit.payment_status !== 'paid' && (
              <Tag
                label={PAYMENT_STATUS_LABEL[visit.payment_status]}
                bg={visit.payment_status === 'failed' ? colors.dangerSoft : colors.fill}
                color={visit.payment_status === 'failed' ? colors.dangerDark : colors.textMuted}
                height={22}
                fontSize={10.5}
              />
            )}
          </View>
        </Card>

        {!!visiteeName && (
          <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Avatar initials={initialsOf(hasDependent ? patientInfo?.dependent_first_name ?? null : patientInfo?.first_name ?? null, hasDependent ? patientInfo?.dependent_last_name ?? null : patientInfo?.last_name ?? null)} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={t(14, 800)}>{visiteeName}</Text>
              <Text style={t(12, 400, colors.textMuted)}>
                {hasDependent ? patientInfo?.dependent_relation ?? 'Dependent' : 'Account holder'}
                {patientInfo?.dob ? ` · DOB ${patientInfo.dob}` : ''}
              </Text>
              {hasDependent && (
                <Text style={t(11, 400, colors.textFaint)}>{`Booked by ${patientInfo?.first_name} ${patientInfo?.last_name}`}</Text>
              )}
            </View>
          </Card>
        )}

        {!!patientInfo && (patientInfo.phone || patientInfo.email) && (
          <Card style={{ gap: 10 }}>
            <Text style={t(13, 700, colors.textBody)}>Contact</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {!!patientInfo.phone && <InlineButton label="Call" onPress={onCall} variant="solid" height={42} fontSize={13} />}
              {!!patientInfo.email && <InlineButton label="Email" onPress={onEmail} variant="outline" height={42} fontSize={13} />}
            </View>
          </Card>
        )}

        {!!patientInfo && (patientInfo.blood_type || patientInfo.conditions?.length || patientInfo.allergies?.length) && (
          <Card style={{ gap: 10 }}>
            <Text style={t(13, 700, colors.textBody)}>Medical basics</Text>
            {!!patientInfo.blood_type && (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={t(12.5, 400, colors.textMuted)}>Blood type</Text>
                <Text style={t(12.5, 700)}>{patientInfo.blood_type}</Text>
              </View>
            )}
            {!!patientInfo.conditions?.length && (
              <View style={{ gap: 2 }}>
                <Text style={t(12.5, 400, colors.textMuted)}>Conditions</Text>
                <Text style={t(12.5, 600, colors.textBody)}>{patientInfo.conditions.join(', ')}</Text>
              </View>
            )}
            {!!patientInfo.allergies?.length && (
              <View style={{ gap: 2, backgroundColor: colors.dangerSoft, borderRadius: radius.sm, padding: 10 }}>
                <Text style={t(11.5, 700, colors.dangerDark)}>⚠ Allergies</Text>
                <Text style={t(12.5, 700, colors.dangerDark)}>{patientInfo.allergies.join(', ')}</Text>
              </View>
            )}
          </Card>
        )}

        {visit.status === 'en_route' &&
          (locationOn && sharing ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.successSoft, borderRadius: radius.sm, padding: 12 }}>
              <Pulse size={8} color={colors.success} />
              <Text style={t(12, 700, colors.successDark)}>Sharing your location with the patient</Text>
            </View>
          ) : locationOn && sharing === null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.fill, borderRadius: radius.sm, padding: 12 }}>
              <Pulse size={8} color={colors.borderStrong} />
              <Text style={t(12, 700, colors.textMuted)}>Starting to share your location…</Text>
            </View>
          ) : locationOn ? (
            <Note tone="warning" icon="alertTriangle">
              Your location isn't reaching the patient right now (connection problem). Your visit status still updates, so keep going.
            </Note>
          ) : locationDenied ? (
            <View style={{ gap: 8, backgroundColor: colors.warningSoft, borderRadius: radius.sm, padding: 12 }}>
              <Text style={t(12, 700, colors.warningDark)}>Location is off, so the patient can't see you on the map.</Text>
              <InlineButton label="Open settings" onPress={openSettings} variant="outline" height={36} fontSize={12} />
            </View>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.fill, borderRadius: radius.sm, padding: 12 }}>
              <Pulse size={8} color={colors.borderStrong} />
              <Text style={t(12, 700, colors.textMuted)}>Starting location…</Text>
            </View>
          ))}

        {(visit.status === 'matched' || visit.status === 'en_route') && (
          <Card style={{ gap: 10 }}>
            <Text style={t(13.5, 800)}>Directions</Text>
            {!!destination && mapsAvailable() && <VisitMap destination={destination} myPosition={myPosition} route={roadRoute} />}
            {!!distanceLine && <Text style={t(13, 700, colors.primary)}>{distanceLine}</Text>}
            {!destination && (
              <Text style={t(12, 400, colors.textMuted)}>This address has no map pin, so navigation will search the address text. Double-check it on arrival.</Text>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {navApps().map(({ app, label }) => (
                <InlineButton key={app} label={label} onPress={() => onNavigate(app)} variant="outline" height={40} fontSize={12.5} />
              ))}
            </View>
            {visit.status === 'en_route' && (
              <Text style={t(11, 400, colors.textFaint)}>
                Your location stops sharing while you're in another app. Come back to SmartCare to keep the patient updated.
              </Text>
            )}
          </Card>
        )}

        {visit.status === 'in_progress' && (
          <Card style={{ gap: 8 }}>
            <Text style={t(13.5, 800)}>Visit notes</Text>
            <TextInput
              value={visit.notes ?? ''}
              onChangeText={onNotesChange}
              placeholder="What did you do during this visit?"
              placeholderTextColor={colors.textFaint}
              multiline
              style={[t(13, 500, colors.textBody), { minHeight: 70, textAlignVertical: 'top' }]}
            />
            {!!visit.notes && (
              <Text style={t(11, 400, colors.textFaint)}>
                {draftRestored ? 'Restored your unsent note · ' : ''}Saved on this phone — sent when you complete the visit
              </Text>
            )}
          </Card>
        )}

        {(visit.status === 'completed' || visit.status === 'cancelled') && (!!visit.notes || visit.rating != null || !!visit.cancellation_reason) && (
          <Card style={{ gap: 10 }}>
            {visit.rating != null && (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={t(12.5, 400, colors.textMuted)}>Patient rating</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                  <Icon name="star" size={12} color={colors.warning} strokeWidth={2} />
                  <Text style={t(12.5, 700)}>{`${visit.rating}/5`}</Text>
                </View>
              </View>
            )}
            {visit.status === 'cancelled' && !!visit.cancellation_reason && (
              <View style={{ gap: 2 }}>
                <Text style={t(12.5, 400, colors.textMuted)}>Cancellation reason</Text>
                <Text style={t(12.5, 600, colors.textBody)}>{visit.cancellation_reason}</Text>
              </View>
            )}
            {!!visit.notes && (
              <View style={{ gap: 2 }}>
                <Text style={t(12.5, 400, colors.textMuted)}>Visit notes</Text>
                <Text style={t(12.5, 600, colors.textBody)}>{visit.notes}</Text>
              </View>
            )}
          </Card>
        )}

        {visit.status === 'completed' && pastVitals.length > 0 && (
          <View style={{ gap: 10 }}>
            <Text style={t(13, 700, colors.textBody)}>{`Vitals recorded (${pastVitals.length})`}</Text>
            {pastVitals.map((entry, i) => (
              <VitalsEntryCard key={entry.id} entry={entry} delay={Math.min(i, 6) * 30} />
            ))}
          </View>
        )}

        {visit.status === 'in_progress' && (
          <OutlineButton label="Record vitals" onPress={() => navigation.navigate('Vitals', { visitId: visit.id })} height={48} fontSize={14} />
        )}

        {!activeLifecycle && (
          <Note tone="neutral" icon="infoCircle">
            Patient details are no longer available for a completed or cancelled visit — access is scoped to the active visit only.
          </Note>
        )}
      </ScrollView>

      <View style={{ paddingHorizontal: 22, paddingBottom: 24, gap: 10 }}>
        {visit.status === 'matched' && otherInProcess ? (
          <>
            <Note tone="warning" icon="alertTriangle">
              {`You have a visit in progress at ${otherInProcess.address}. Complete or cancel it before starting this one.`}
            </Note>
            <PrimaryButton label="Go to current visit" onPress={() => openOtherVisit(otherInProcess)} height={52} fontSize={15} />
          </>
        ) : (
          !!step && <PrimaryButton label={step.label} onPress={onAdvance} loading={busy} height={52} fontSize={15} />
        )}
        {(visit.status === 'matched' || visit.status === 'en_route') &&
          (cancelOpen ? (
            <Card style={{ gap: 10 }}>
              <Text style={t(13.5, 800)}>Why are you cancelling?</Text>
              <Text style={t(12, 400, colors.textMuted)}>The patient is notified and sees this reason.</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {CANCEL_REASONS.map((r) => (
                  <Chip key={r} label={r} active={cancelReason === r} onPress={() => setCancelReason(r)} height={34} />
                ))}
              </View>
              {cancelReason === 'Other' && (
                <TextInput
                  value={cancelOther}
                  onChangeText={setCancelOther}
                  placeholder="Short reason for the patient"
                  placeholderTextColor={colors.textFaint}
                  maxLength={200}
                  style={[t(13, 500, colors.textBody), { backgroundColor: colors.fill, borderRadius: radius.sm, padding: 10 }]}
                />
              )}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <InlineButton label="Keep visit" onPress={() => setCancelOpen(false)} variant="outline" height={42} fontSize={13} />
                <InlineButton label={cancelling ? 'Cancelling…' : 'Cancel visit'} onPress={cancelling ? undefined : onConfirmCancel} variant="solid" height={42} fontSize={13} />
              </View>
            </Card>
          ) : (
            <OutlineButton label="Cancel visit" onPress={onCancel} height={46} fontSize={13} color={colors.dangerDark} borderColor={colors.dangerBorder} />
          ))}
      </View>
    </Screen>
  );
}

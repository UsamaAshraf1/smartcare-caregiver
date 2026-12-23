/**
 * The caregiver's home screen. Spec §3 originally speced this as an open
 * self-claim pool plus "my active queue", but this org's patients book a
 * specific staff member's slot directly (see state/homecare.tsx's module
 * comment on staff_slot_id) — visits arrive already `matched`, so the
 * open-request pool is always empty here and was removed from this screen
 * rather than shown permanently blank. It's still implemented in
 * state/homecare.tsx (fetchOpenHomeCareRequests / claimHomeCareVisit) for
 * an org — or a future flow on this one — that actually uses it.
 *
 * Polls every 8s as a backstop to push (a push only arrives on a device
 * build with notification permission granted). New cards fade/rise in as they appear (keyed by
 * visit.id, so only genuinely new visits animate — existing ones don't
 * re-trigger on every poll).
 *
 * A failed refresh never empties the list: the last visits stay on screen
 * with an "offline" note and a Retry button, because a caregiver on the road
 * losing signal must not see their jobs disappear. Each card names the
 * patient (looked up once per visit) and marks today's visits.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, ScrollView, RefreshControl, Pressable } from 'react-native';
import type { CompositeScreenProps } from '@react-navigation/native';
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Card, InlineButton, Note, Screen, ScreenHeader, Tag, Toggle } from '../../components/ui';
import { FadeInUp, Pulse } from '../../components/motion';
import { useProfile, CAREGIVER_TYPE_LABEL } from '../../state/profile';
import { loadMyCaregiverQueue, fetchHomeCareServices, fetchPatientInfo, isInProcess, HomeCareService, HomeCareVisit, PAYMENT_STATUS_LABEL } from '../../state/homecare';
import { showAlert } from '../../components/AppAlert';
import { tapHaptic, warningHaptic } from '../../lib/haptics';
import { colors, t } from '../../theme';
import type { RootStackParamList, TabParamList } from '../../navigation/types';

type Props = CompositeScreenProps<BottomTabScreenProps<TabParamList, 'Queue'>, NativeStackScreenProps<RootStackParamList>>;

const STATUS_LABEL: Record<string, string> = {
  matched: 'Matched — head out when ready',
  en_route: 'En route',
  in_progress: 'In progress',
};

/** Same calendar day on the phone, which is set to Dubai time. */
function isToday(iso: string): boolean {
  return new Date(iso).toDateString() === new Date().toDateString();
}

function VisitCard({
  visit,
  service,
  patientName,
  delay,
  waiting,
  onPress,
}: {
  visit: HomeCareVisit;
  service?: HomeCareService;
  patientName?: string;
  delay: number;
  /** Another visit is in process, so this one can't be started yet. */
  waiting: boolean;
  onPress: () => void;
}) {
  const current = isInProcess(visit);
  return (
    <FadeInUp delay={delay}>
      <Card style={{ gap: 10, ...(current ? { borderWidth: 1.5, borderColor: colors.primary } : null) }}>
        {current && <Text style={t(11, 800, colors.primary)}>CURRENT VISIT</Text>}
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flex: 1, gap: 2 }}>
            {!!service && <Text style={t(11.5, 800, colors.primary)}>{`${service.name} · ${service.duration_minutes} min`}</Text>}
            {!!patientName && <Text style={t(14.5, 800)}>{patientName}</Text>}
            <Text style={t(patientName ? 13 : 14.5, patientName ? 600 : 800, patientName ? colors.textBody : undefined)}>{visit.address}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {isToday(visit.scheduled_at) && <Tag label="Today" bg={colors.successSoft} color={colors.successDark} height={20} fontSize={10.5} />}
              <Text style={t(12, 400, colors.textMuted)}>
                {new Date(visit.scheduled_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
              </Text>
            </View>
          </View>
          <Tag label={`AED ${visit.fee_aed ?? '—'}`} bg={colors.primarySoft} color={colors.primary} height={26} fontSize={11.5} />
        </View>
        {!!visit.address_note && <Text style={t(11.5, 400, colors.textFaint)}>{visit.address_note}</Text>}
        {visit.payment_status !== 'paid' && (
          <Text style={t(11, 700, visit.payment_status === 'failed' ? colors.dangerDark : colors.textFaint)}>
            {PAYMENT_STATUS_LABEL[visit.payment_status]}
          </Text>
        )}
        <InlineButton
          label={waiting ? 'Finish your current visit first' : STATUS_LABEL[visit.status] ?? 'Open'}
          onPress={onPress}
          variant={current ? 'solid' : 'outline'}
          height={42}
          fontSize={13}
        />
      </Card>
    </FadeInUp>
  );
}

export default function QueueScreen({ navigation }: Props) {
  const { profile, setOnDuty } = useProfile();
  const [mine, setMine] = useState<HomeCareVisit[]>([]);
  const [services, setServices] = useState<Record<string, HomeCareService>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [togglingDuty, setTogglingDuty] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const askedNames = useRef(new Set<string>());

  const load = useCallback(async () => {
    const [queue, catalog] = await Promise.all([loadMyCaregiverQueue(), fetchHomeCareServices()]);
    if (Object.keys(catalog).length) setServices(catalog);
    if (queue.visits === null) {
      // Keep whatever list is on screen; just say we couldn't refresh it.
      setLoadError(queue.error ?? 'Network error');
      return;
    }
    setMine(queue.visits);
    setLoaded(true);
    setLoadError(null);
    setLastLoadedAt(new Date());
    // Patient names: one lookup per visit; a lookup that fails (patchy
    // network) is tried again on the next poll instead of leaving the card
    // without a name (seen once on Azure, 23 Dec).
    queue.visits
      .filter((v) => !askedNames.current.has(v.id))
      .forEach((v) => {
        askedNames.current.add(v.id);
        fetchPatientInfo(v.id).then((info) => {
          if (!info) {
            askedNames.current.delete(v.id);
            return;
          }
          const name = info.dependent_first_name
            ? `${info.dependent_first_name} ${info.dependent_last_name ?? ''}`.trim()
            : `${info.first_name ?? ''} ${info.last_name ?? ''}`.trim();
          if (name) setNames((n) => ({ ...n, [v.id]: name }));
        });
      });
  }, []);

  useEffect(() => {
    load();
    const interval = setInterval(load, 8000);
    return () => clearInterval(interval);
  }, [load]);

  const onRefresh = async () => {
    tapHaptic();
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const onToggleDuty = async () => {
    if (!profile) return;
    tapHaptic();
    setTogglingDuty(true);
    const { error } = await setOnDuty(!profile.caregiver_active);
    setTogglingDuty(false);
    if (error) {
      warningHaptic();
      showAlert('Could not update your status', error);
    }
  };

  const hasCurrent = mine.some(isInProcess);
  const typeLabel = profile?.caregiver_type ? CAREGIVER_TYPE_LABEL[profile.caregiver_type] : null;
  const onDuty = !!profile?.caregiver_active;

  return (
    <Screen>
      <ScreenHeader
        title="Job queue"
        subtitle={typeLabel ?? undefined}
        titleSize={22}
        right={
          <View style={{ alignItems: 'center', gap: 4 }}>
            <Toggle value={onDuty} onPress={togglingDuty ? undefined : onToggleDuty} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              {onDuty && <Pulse size={6} color={colors.success} />}
              <Text style={t(10, 700, onDuty ? colors.success : colors.textFaint)}>{onDuty ? 'On duty' : 'Off duty'}</Text>
            </View>
          </View>
        }
      />

      <ScrollView
        contentContainerStyle={{ paddingTop: 14, paddingHorizontal: 22, paddingBottom: 30, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={t(13, 700, colors.textBody)}>My visits</Text>
          <Pressable
            onPress={() => {
              tapHaptic();
              navigation.navigate('PastVisits');
            }}
            hitSlop={8}
          >
            <Text style={t(12.5, 800, colors.primary)}>Past visits</Text>
          </Pressable>
        </View>
        {!!loadError && (
          <View style={{ gap: 8 }}>
            <Note tone="danger" icon="alertTriangle">
              {lastLoadedAt
                ? `Can't reach the server. Showing your visits as of ${lastLoadedAt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`
                : "Can't reach the server, so your visits couldn't be loaded."}
            </Note>
            <InlineButton label="Retry" onPress={onRefresh} variant="outline" height={38} fontSize={12.5} />
          </View>
        )}
        {mine.length === 0 ? (
          loaded && !loadError ? (
            <Text style={t(12.5, 400, colors.textFaint)}>No visits assigned yet. New ones you're matched to will show up here.</Text>
          ) : !loaded && !loadError ? (
            <Text style={t(12.5, 400, colors.textFaint)}>Loading your visits…</Text>
          ) : null
        ) : (
          // The visit in process (at most one — see isInProcess) is pinned on
          // top; the rest keep the queue's scheduled-time order.
          [...mine.filter(isInProcess), ...mine.filter((v) => !isInProcess(v))].map((visit, i) => (
            <VisitCard
              key={visit.id}
              visit={visit}
              service={services[visit.service_id]}
              patientName={names[visit.id]}
              delay={i * 40}
              waiting={hasCurrent && !isInProcess(visit)}
              onPress={() => navigation.navigate('VisitDetail', { visit })}
            />
          ))
        )}
      </ScrollView>
    </Screen>
  );
}

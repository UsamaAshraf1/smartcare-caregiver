/**
 * "My work" — salary model (decision 23 Dec): completed visits and time at
 * patients' homes this week, this month and last month. No money amounts.
 * Time = arrival ("I've arrived") to "Complete visit".
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, RefreshControl } from 'react-native';
import { Screen, ScreenHeader, Card, Note } from '../../components/ui';
import { FadeInUp } from '../../components/motion';
import { fetchWorkSummary, formatHours, WorkPeriod } from '../../state/account';
import { colors, t } from '../../theme';
import type { ScreenProps } from '../../navigation/types';

export default function WorkSummaryScreen({ navigation }: ScreenProps<'WorkSummary'>) {
  const [periods, setPeriods] = useState<WorkPeriod[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const res = await fetchWorkSummary();
    if (res.error) setError("Couldn't load your visits. Pull down to try again.");
    else {
      setError(null);
      setPeriods(res.periods ?? []);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <Screen>
      <ScreenHeader title="My work" onBack={() => navigation.goBack()} />
      <ScrollView
        contentContainerStyle={{ padding: 22, gap: 14 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        {!!error && <Note tone="danger" icon="alertTriangle">{error}</Note>}
        {(periods ?? []).map((p, i) => (
          <FadeInUp key={p.label} delay={i * 40}>
            <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={t(14, 800)}>{p.label}</Text>
              <View style={{ alignItems: 'flex-end', gap: 2 }}>
                <Text style={t(15, 800)}>{`${p.visits} ${p.visits === 1 ? 'visit' : 'visits'}`}</Text>
                <Text style={t(12, 400, colors.textMuted)}>{`${formatHours(p.minutes)} with patients`}</Text>
              </View>
            </Card>
          </FadeInUp>
        ))}
        <Note tone="neutral" icon="infoCircle">
          Completed visits only. Time counts from "I've arrived" to "Complete visit". Questions about pay go to your clinic.
        </Note>
      </ScrollView>
    </Screen>
  );
}

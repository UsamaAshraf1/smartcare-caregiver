/**
 * Account deletion (Google Play requirement; backend migration 062).
 * The request takes the caregiver off duty at once and signs them out; the
 * clinic completes the deletion. Refused while visits remain to be done.
 */
import React, { useState } from 'react';
import { View, Text, ScrollView, TextInput } from 'react-native';
import { Screen, ScreenHeader, Card, Note, OptionChip, OutlineButton } from '../../components/ui';
import { showAlert } from '../../components/AppAlert';
import { requestAccountDeletion } from '../../state/account';
import { useSession } from '../../state/session';
import { warningHaptic } from '../../lib/haptics';
import { colors, t } from '../../theme';
import type { ScreenProps } from '../../navigation/types';

const REASONS = ['Leaving the clinic', 'No longer working as a caregiver', 'Privacy', 'Other'];

export default function DeleteAccountScreen({ navigation }: ScreenProps<'DeleteAccount'>) {
  const { signOut } = useSession();
  const [reason, setReason] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const text = reason === 'Other' ? other.trim() || 'Other' : reason;
    setBusy(true);
    const { error } = await requestAccountDeletion(text);
    setBusy(false);
    if (error) {
      warningHaptic();
      showAlert("Can't delete yet", error);
      return;
    }
    showAlert('Deletion requested', 'You are now off duty and will be signed out. Your clinic completes the deletion, usually within 7 days. Sign in again before then if you change your mind.', [
      { text: 'OK', onPress: signOut },
    ]);
  };

  const confirm = () => {
    warningHaptic();
    showAlert('Delete your account?', 'This cannot be undone once your clinic completes it.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: submit },
    ]);
  };

  return (
    <Screen>
      <ScreenHeader title="Delete account" onBack={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: 22, gap: 16 }}>
        <Card style={{ gap: 10 }}>
          <Text style={t(14, 800)}>What happens</Text>
          {[
            'You go off duty straight away and are signed out.',
            'Your clinic completes the deletion, usually within 7 days. Until then you can sign in and cancel it.',
            'Your name, phone, licence, availability and sign-in are removed.',
            'Visit records you created (notes, vitals) are kept, as medical records must be, but no longer show your name.',
          ].map((line) => (
            <Text key={line} style={t(13, 400, colors.textBody)}>{`•  ${line}`}</Text>
          ))}
        </Card>
        <Note tone="warning" icon="alertTriangle">Finish or cancel any upcoming visits first. Deletion is refused while you still have visits to do.</Note>
        <Text style={t(13.5, 700, colors.textBody)}>Why are you leaving? (optional)</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {REASONS.map((r) => (
            <OptionChip key={r} label={r} active={reason === r} onPress={() => setReason(reason === r ? null : r)} />
          ))}
        </View>
        {reason === 'Other' && (
          <TextInput
            value={other}
            onChangeText={setOther}
            placeholder="Tell us more"
            placeholderTextColor={colors.textFaint}
            maxLength={300}
            style={[t(14, 400, colors.text), { backgroundColor: colors.fill, borderRadius: 14, padding: 14, minHeight: 80, textAlignVertical: 'top' }]}
            multiline
          />
        )}
        <OutlineButton label={busy ? 'Sending…' : 'Delete my account'} onPress={busy ? undefined : confirm} color={colors.dangerDark} borderColor={colors.dangerBorder} height={50} fontSize={14} />
      </ScrollView>
    </Screen>
  );
}

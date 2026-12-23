/** Shown instead of the app when the signed-in caregiver has asked for their account to be deleted. */
import React, { useState } from 'react';
import { View, Text } from 'react-native';
import { Screen, PrimaryButton, OutlineButton, Note } from '../../components/ui';
import { cancelAccountDeletion, formatDate } from '../../state/account';
import { useSession } from '../../state/session';
import { colors, t } from '../../theme';

export default function DeletionPendingScreen({ requestedAt, onCancelled }: { requestedAt: string; onCancelled: () => void }) {
  const { signOut } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Screen>
      <View style={{ flex: 1, justifyContent: 'center', padding: 28, gap: 16 }}>
        <Text style={t(20, 800)}>Account deletion requested</Text>
        <Text style={t(13.5, 400, colors.textMuted)}>
          {`You asked to delete your account on ${formatDate(requestedAt)}. Your clinic will complete it soon. You are off duty and can't take visits until then.`}
        </Text>
        {!!error && <Note tone="danger" icon="alertTriangle">{error}</Note>}
        <PrimaryButton
          label="Keep my account"
          loading={busy}
          onPress={async () => {
            setBusy(true);
            const res = await cancelAccountDeletion();
            setBusy(false);
            if (res.error) setError(res.error);
            else onCancelled();
          }}
        />
        <OutlineButton label="Sign out" onPress={signOut} height={50} fontSize={14} />
        <Text style={t(12, 400, colors.textFaint)}>Keeping your account does not put you back on duty; switch that on in Profile.</Text>
      </View>
    </Screen>
  );
}

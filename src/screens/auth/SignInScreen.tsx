/**
 * Spec §2 "Sign in": Supabase Auth SDK signInWithPassword(email, password),
 * same GoTrue instance the patient app uses. There is no self-service
 * sign-up — accounts are created one at a time by an org admin — so this
 * screen only ever calls signInWithEmail.
 */
import React, { useState } from 'react';
import { View, Text, Image, Pressable, KeyboardAvoidingView, Platform } from 'react-native';
import { Screen, PrimaryButton, Note } from '../../components/ui';
import { FadeInUp } from '../../components/motion';
import { Field } from '../../components/forms';
import { colors, t } from '../../theme';
import { useSession } from '../../state/session';
import { warningHaptic, successHaptic } from '../../lib/haptics';
import { sendPasswordReset } from '../../state/account';

/**
 * No navigation call on success on purpose: a successful signInWithEmail
 * flips useSession().signedIn to true, and RootNavigator (App.tsx) reacts
 * to that by swapping this screen out for Tabs itself — see the comment
 * on RootNavigator for why that's the right place for this to happen.
 */
export default function SignInScreen() {
  const { signInWithEmail } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "Forgot password?" mode: same screen, e-mail only.
  const [resetMode, setResetMode] = useState(false);
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);

  const onSendReset = async () => {
    setBusy(true);
    setError(null);
    const { error: resetError } = await sendPasswordReset(email);
    setBusy(false);
    if (resetError) {
      warningHaptic();
      setError(resetError);
      return;
    }
    successHaptic();
    setResetSentTo(email.trim().toLowerCase());
  };

  const toggleReset = (on: boolean) => {
    setResetMode(on);
    setResetSentTo(null);
    setError(null);
  };

  const onSubmit = async () => {
    if (!email.trim() || !password) {
      warningHaptic();
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    setError(null);
    const { error: signInError } = await signInWithEmail(email.trim(), password);
    setBusy(false);
    if (signInError) {
      warningHaptic();
      setError(signInError);
    }
  };

  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <View style={{ flex: 1, paddingHorizontal: 26, paddingTop: 90, gap: 28 }}>
          <View style={{ alignItems: 'center', gap: 14 }}>
            <Image source={require('../../../assets/logo-mark.png')} style={{ width: 56, height: 56 }} resizeMode="contain" />
            <View style={{ alignItems: 'center', gap: 4 }}>
              <Text style={t(21, 800)}>Caregiver sign in</Text>
              <Text style={[t(13, 400, colors.textMuted), { textAlign: 'center' }]}>
                Use the email and password your coordinator set up for you
              </Text>
            </View>
          </View>

          {resetMode ? (
            <View style={{ gap: 16 }}>
              <Text style={t(16, 800)}>Reset your password</Text>
              <Text style={t(13, 400, colors.textMuted)}>We'll email you a link. Open it on this phone, choose a new password, then sign in here.</Text>
              <Field label="Email" icon="mail" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} placeholder="you@smartcare.ae" />
              {!!error && (
                <FadeInUp distance={4}>
                  <Note tone="danger" icon="alertTriangle">{error}</Note>
                </FadeInUp>
              )}
              {resetSentTo ? (
                <Note tone="success" icon="check">{`If ${resetSentTo} has a caregiver account, a reset link is on its way. Check your inbox (and spam).`}</Note>
              ) : (
                <PrimaryButton label="Send reset link" onPress={onSendReset} loading={busy} />
              )}
              <Pressable onPress={() => toggleReset(false)} hitSlop={8} style={{ alignSelf: 'center' }}>
                <Text style={t(13, 700, colors.primary)}>Back to sign in</Text>
              </Pressable>
            </View>
          ) : (
          <View style={{ gap: 16 }}>
            <Field label="Email" icon="mail" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} placeholder="you@smartcare.ae" />
            <Field
              label="Password"
              icon="lock"
              secureTextEntry={!showPassword}
              value={password}
              onChangeText={setPassword}
              placeholder="••••••••"
              trailing={
                <Pressable onPress={() => setShowPassword((v) => !v)} hitSlop={8}>
                  <Text style={t(12, 700, colors.primary)}>{showPassword ? 'Hide' : 'Show'}</Text>
                </Pressable>
              }
            />
            {!!error && (
              <FadeInUp distance={4}>
                <Note tone="danger" icon="alertTriangle">{error}</Note>
              </FadeInUp>
            )}
            <PrimaryButton label="Sign in" onPress={onSubmit} loading={busy} />
            <Pressable onPress={() => toggleReset(true)} hitSlop={8} style={{ alignSelf: 'center' }}>
              <Text style={t(13, 700, colors.primary)}>Forgot password?</Text>
            </Pressable>
          </View>
          )}

          <Note tone="neutral" icon="infoCircle">
            No self-signup — caregiver accounts are provisioned by an admin. If you don't have login details yet, contact your coordinator.
          </Note>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}

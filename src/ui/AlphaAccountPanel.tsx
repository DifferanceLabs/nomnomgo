import type { NomNomGoTheme } from './theme';
import { useTheme, useThemedStyles } from './ThemeProvider';
import React, { useState, type RefObject } from 'react';
import { Platform, type ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { accountRequest, getAlphaAccount } from '../data/accountStorage';
import { ActionButton as Button } from './primitives';
import { ShareMessage } from './ShareMessage';
import { InviteFormSection } from './InviteFormSection';

const metricsLabels: Record<string, string> = {
  friendships: 'Active friendships',
  accounts: 'Accounts', active7Days: 'Active in 7 days', invitations: 'Invitations created',
  acceptedInvitations: 'Invitations accepted', accountLoads: 'Account loads',
  saveOperations: 'Cloud save operations', savedPlans: 'Saved plan copies',
  accountApiRequests: 'Account API requests',
  planningRecords: 'Planning records', favorites: 'Favorite places',
  reportedPlacesCallsMonth: 'Reported Places searches this month',
  sharedPlans: 'Shared plans', lockedPlans: 'Locked shared plans', memberships: 'Plan memberships',
  rsvps: 'Answered RSVPs', suggestions: 'Shared suggestions', votes: 'Shared votes',
  rsvpChanges: 'RSVP changes', planInvitations: 'Plan invitations created',
};

export function AlphaAccountPanel({ onOpenSharedPlans, inviteScrollRef }: { onOpenSharedPlans?: () => void; inviteScrollRef?: RefObject<ScrollView | null> }) {
  const { theme: { colors } } = useTheme();
  const styles = useThemedStyles(createStyles);
  const account = getAlphaAccount();
  const [email, setEmail] = useState('');
  const [invitedEmail, setInvitedEmail] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [metrics, setMetrics] = useState<Record<string, number> | null>(null);
  if (!account) return null;
  const url = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : '';
  const invitation = `Join me on NomNomGo to test making plans. Open ${url}, choose Open with Differance Labs, and sign in with Google using ${invitedEmail}. Then choose NomNomGo in your apps. Your alpha access is ready. Your first NomNomGo sign-in connects us as friends for future plans.`;
  const invite = async () => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    setInvitedEmail('');
    try {
      const target = email.trim().toLowerCase();
      await accountRequest({ action: 'invite', email: target });
      setInvitedEmail(target);
      setMessage('Alpha access is ready. Send the invitation below.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not create invitation.'); }
    finally { setBusy(false); }
  };
  const loadMetrics = async () => {
    try {
      const [accounts, plans, friends] = await Promise.all([
        accountRequest<Record<string, number>>({ action: 'metrics' }),
        accountRequest<Record<string, number>>({ action: 'plan.metrics' }),
        accountRequest<Record<string, number>>({ action: 'friend.metrics' }),
      ]);
      setMetrics({ ...accounts, ...plans, ...friends });
    }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not load usage.'); }
  };
  return (
    <InviteFormSection title="Invite a friend" titleStyle={styles.title} style={styles.panel} scrollRef={inviteScrollRef}>
      <Text style={styles.copy}>Use their Google email. Their first sign-in connects you as friends. Up to 10 new invites a day.</Text>
      <TextInput
        style={styles.input} value={email} onChangeText={setEmail} placeholder="Their Google account email"
        placeholderTextColor={colors.textTertiary} accessibilityLabel="Invitee Google account email"
        keyboardType="email-address" autoCapitalize="none" autoCorrect={false} editable={!busy}
      />
      <Button label="Invite by email or text" onPress={invite} loading={busy} disabled={!email.trim()} size="compact" />
      {message ? <Text accessibilityRole="alert" style={styles.copy}>{message}</Text> : null}
      {invitedEmail ? <ShareMessage key={invitedEmail} email={invitedEmail} message={invitation} /> : null}
      {onOpenSharedPlans ? <Button label="My plans" onPress={onOpenSharedPlans} size="compact" /> : null}
      {account.isAdmin ? <Button label="Refresh alpha usage" onPress={loadMetrics} size="compact" /> : null}
      {metrics ? (
        <View>
          {Object.entries(metricsLabels).map(([key, label]) => <Text key={key} style={styles.copy}>{label}: {metrics[key] ?? 0}</Text>)}
          <Text style={styles.copy}>Places counts are reported by clients and omit other providers and some request types. They are not billing totals.</Text>
        </View>
      ) : null}
    </InviteFormSection>
  );
}

const createStyles = ({ colors }: NomNomGoTheme) => StyleSheet.create({
  panel: { gap: 12, marginVertical: 12 }, title: { color: colors.textPrimary, fontSize: 18, fontWeight: '700' },
  copy: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  input: { backgroundColor: colors.surfaceRaised, borderColor: colors.borderStrong, borderWidth: 1, borderRadius: 10, padding: 12, color: colors.textPrimary, minHeight: 44 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

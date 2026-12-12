import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { changeSharedPlan, type SharedPlan } from '../data/sharedPlans';
import { ActionButton } from './primitives';
import { useThemedStyles } from './ThemeProvider';
import type { NomNomGoTheme } from './theme';

type Props = {
  plan: SharedPlan;
  viewerId?: string;
  disabled?: boolean;
  onSaved: (updated: SharedPlan) => void;
  onViewPeople?: () => void;
};

export function LockedItineraryAcknowledgment({ plan, viewerId, disabled, onSaved, onViewPeople }: Props) {
  const styles = useThemedStyles(createStyles);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const version = plan.lockedVersion;
  const viewer = plan.participants.find(person => person.userId === viewerId);
  if (plan.status !== 'locked' || !version || !viewer) return null;

  const owner = viewer.userId === plan.ownerId;
  const invitees = plan.participants.filter(person => person.role !== 'owner');
  const seen = invitees.filter(person => person.seenVersion === version).length;
  const acknowledge = async () => {
    if (inFlight.current || disabled || owner || viewer.seenVersion === version) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      onSaved(await changeSharedPlan(plan, 'plan.acknowledge', { lockedVersion: version }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save your acknowledgment. Try again.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return <View style={styles.panel}>
    <Text accessibilityRole="header" style={styles.title}>Locked itinerary<Text style={styles.metadata}> · Version {version}</Text></Text>
    {owner ? <>
      <Text accessibilityLiveRegion="polite" style={styles.metadata}>{invitees.length ? `${seen} of ${invitees.length} acknowledged this version` : 'No invitees yet'}</Text>
      {onViewPeople && invitees.length > 0 ? <ActionButton label="View acknowledgments in Friends" size="compact" tone="ghost" disabled={disabled} onPress={onViewPeople} /> : null}
    </> : viewer.seenVersion === version ? <Text accessibilityLiveRegion="polite" style={styles.metadata}>You’ve marked version {version} as seen.</Text> : <>
      {viewer.seenVersion ? <Text style={styles.metadata}>You last acknowledged version {viewer.seenVersion}.</Text> : null}
      <Text style={styles.copy}>Let the organizer know you’ve reviewed this itinerary. Your RSVP stays the same.</Text>
      <ActionButton label="Seen this version" size="compact" tone="primary" disabled={disabled} loading={saving} onPress={acknowledge} />
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </>}
  </View>;
}

const createStyles = ({ colors }: NomNomGoTheme) => StyleSheet.create({
  panel: { gap: 6, paddingVertical: 10, alignItems: 'flex-start' },
  title: { color: colors.textPrimary, fontSize: 15, fontWeight: '700' },
  metadata: { color: colors.textSecondary, fontSize: 13, lineHeight: 20, fontWeight: '400' },
  copy: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  error: { color: colors.red, fontSize: 14, lineHeight: 20 },
});

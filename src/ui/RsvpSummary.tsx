import { useTheme } from './ThemeProvider';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { type NomNomGoTheme } from './theme';
import { sharedRsvpLabel, sharedRsvpSummary } from '../data/sharedPlans';

const rsvpPalette = (semanticTones: NomNomGoTheme['semanticTones'], value?: string | null) => value === 'going' ? semanticTones.going
  : value === 'maybe' ? semanticTones.maybe : value === 'cant_make_it' ? semanticTones.danger : semanticTones.neutral;

type RsvpAppearance = 'badge' | 'text';

export function RsvpBadge({ value, pendingLabel = 'Awaiting reply', count, appearance = 'badge' }: {
  value?: string | null; pendingLabel?: string; count?: number; appearance?: RsvpAppearance;
}) {
  const { theme: { semanticTones } } = useTheme();
  const palette = rsvpPalette(semanticTones, value);
  return <Text style={[styles.label, { color: palette.accent },
    appearance === 'badge' && [styles.badge, { backgroundColor: palette.soft }]]}>
    {count !== undefined && `${count} `}{value ? sharedRsvpLabel(value) : pendingLabel}
  </Text>;
}

export function RsvpSummary({ participants, appearance = 'badge' }: {
  participants?: { rsvp?: string | null }[]; appearance?: RsvpAppearance;
}) {
  if (!participants?.length) return null;
  return <View style={[styles.row, appearance === 'text' && styles.textRow]} accessibilityLabel={sharedRsvpSummary(participants)} accessibilityLiveRegion="polite">
    {(['going', 'maybe', 'cant_make_it', ''] as const).map((value) => {
      const count = participants.filter((person) => (person.rsvp || '') === value).length;
      if (!count) return null;
      return <RsvpBadge key={value} value={value} count={count} appearance={appearance} />;
    })}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  textRow: { columnGap: 12 },
  label: { fontSize: 13, lineHeight: 20, fontWeight: '400', alignSelf: 'flex-start' },
  badge: { fontWeight: '600', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
});

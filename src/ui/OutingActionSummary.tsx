import { StyleSheet, Text, View } from 'react-native';
import { useThemedStyles } from './ThemeProvider';
import type { NomNomGoTheme } from './theme';

export type OutingActionContext = {
  title: string;
  dateLabel: string;
  groupLabel: string;
};

export function OutingActionSummary({ outing, heading = outing.title }: { outing: OutingActionContext; heading?: string }) {
  const styles = useThemedStyles(createStyles);
  return <View style={styles.summary}>
    <Text accessibilityRole="header" style={styles.title}>{heading}</Text>
    <Text style={styles.detail}>{outing.dateLabel}</Text>
    <Text style={styles.detail}>Group · {outing.groupLabel}</Text>
  </View>;
}

const createStyles = ({ colors }: NomNomGoTheme) => StyleSheet.create({
  summary: { gap: 3 },
  title: { color: colors.textPrimary, fontSize: 17, fontWeight: '700' },
  detail: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
});

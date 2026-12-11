import { useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { ActionButton } from './primitives';
import { useTheme, useThemedStyles } from './ThemeProvider';
import type { NomNomGoTheme } from './theme';
import { OutingActionSummary, type OutingActionContext } from './OutingActionSummary';

type Props = {
  outing: OutingActionContext;
  revision?: number;
  disabled?: boolean;
  onConfirm: (reason: string, reviewedRevision?: number) => Promise<boolean>;
};

export function PlanCancellationControl({ outing, revision, disabled, onConfirm }: Props) {
  const { theme: { colors } } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [review, setReview] = useState<{ revision?: number } | null>(null);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const close = () => { setReason(''); setError(''); setReview(null); };

  const confirm = async () => {
    if (disabled || inFlight.current || !review || review.revision !== revision) return;
    inFlight.current = true;
    setError('');
    setSubmitting(true);
    try {
      if (await onConfirm(reason.trim(), review.revision)) close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not cancel this outing. Try again.');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  if (!review) return <View testID="outing-cancellation" style={styles.idle}>
    <Text style={styles.context}>{outing.title} · {outing.dateLabel}</Text>
    <ActionButton label="Cancel outing" accessibilityLabel={`Cancel outing, ${outing.title}, ${outing.dateLabel}`}
      size="compact" tone="ghost" disabled={disabled} onPress={() => setReview({ revision })} />
  </View>;

  return <View testID="outing-cancellation" style={styles.panel}>
    <OutingActionSummary outing={outing} heading={`Cancel ${outing.title} for everyone?`} />
    <Text style={styles.copy}>Everyone on the plan will see it as canceled. The itinerary and previous RSVPs will remain available.</Text>
    <Text style={styles.copy}>Reason (optional, visible to everyone on the plan)</Text>
    <TextInput accessibilityLabel="Cancellation reason" style={styles.input} value={reason} onChangeText={setReason}
      maxLength={300} multiline editable={!disabled && !submitting} placeholder="Why did the outing fall through?" placeholderTextColor={colors.textTertiary} />
    {error ? <Text accessibilityRole="alert" style={styles.copy}>{error}</Text> : null}
    {review.revision !== revision ? <Text accessibilityRole="alert" style={styles.copy}>The plan changed. Review the updated outing before confirming.</Text> : null}
    <View style={styles.actions}>
      <ActionButton label="Keep outing" size="compact" disabled={submitting} onPress={close} />
      {review.revision !== revision
        ? <ActionButton label="Review updated outing" size="compact" disabled={disabled || submitting} onPress={() => setReview({ revision })} />
        : <ActionButton label="Confirm cancellation" size="compact" tone="danger" loading={submitting} disabled={disabled} onPress={confirm} />}
    </View>
  </View>;
}

const createStyles = ({ colors }: NomNomGoTheme) => StyleSheet.create({
  idle: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 },
  context: { flexShrink: 1, maxWidth: '100%', color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
  panel: { gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceRaised, borderRadius: 12 },
  copy: { color: colors.textSecondary, fontSize: 15, lineHeight: 21 },
  input: { color: colors.textPrimary, backgroundColor: colors.surface, borderColor: colors.borderStrong, borderWidth: 1, borderRadius: 10, padding: 12, minHeight: 48 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

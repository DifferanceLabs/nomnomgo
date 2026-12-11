import React from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { planDateRangeLabel, sharedPlanSchedule, type SharedPlanSummary } from '../data/sharedPlans';

export function SharedPlanCardSchedule({ plan, style }: { plan: SharedPlanSummary; style: StyleProp<TextStyle> }) {
  const { dateStart, dateEnd, timeLabel, planningWindowLabel } = sharedPlanSchedule(plan);
  return <Text style={style}>{[planDateRangeLabel(dateStart, dateEnd), timeLabel, planningWindowLabel].filter(Boolean).join('\n')}</Text>;
}

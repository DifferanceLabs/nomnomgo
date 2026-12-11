import React, { useRef, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Platform, ScrollView, Text, View, type LayoutChangeEvent, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

type Props = {
  title: string;
  titleStyle: StyleProp<TextStyle>;
  style: StyleProp<ViewStyle>;
  scrollRef?: RefObject<ScrollView | null>;
  children: ReactNode;
};

// Render as a direct child of the owning scroll view so layout.y uses its content coordinates.
export function InviteFormSection({ title, titleStyle, style, scrollRef, children }: Props) {
  const headingRef = useRef<Text>(null);
  const revealed = useRef(false);
  const reveal = (event: LayoutChangeEvent) => {
    if (!scrollRef?.current || !headingRef.current || revealed.current) return;
    revealed.current = true;
    scrollRef.current.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 8), animated: false });
    if (Platform.OS === 'web') {
      if (headingRef.current instanceof HTMLElement) headingRef.current.focus({ preventScroll: true });
    } else {
      AccessibilityInfo.sendAccessibilityEvent(headingRef.current, 'focus');
    }
  };

  return (
    <View style={style} onLayout={scrollRef ? reveal : undefined}>
      <Text ref={headingRef} accessibilityRole="header" {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})} style={titleStyle}>{title}</Text>
      {children}
    </View>
  );
}

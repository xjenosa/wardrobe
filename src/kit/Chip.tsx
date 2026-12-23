import { Pressable, StyleSheet, Text } from 'react-native';

import { font } from '../theme/font';
import type { Icon } from '../theme/icons';
import { light } from '../theme/tokens';
import { reach } from './reach';

/* THE CHIPS THE PLATES DRAW: a ruled pill that fills with ink when it is on.
   Three looks, one for each place they sit.

   option    Season and Style on the garment form (Figs 18 and 19), 38 tall
   filter    the category row over the closet (Fig 15), 32, in capitals
   preset    the five warmth words under "Not sure?" (Figs 18 and 19), 32, in
             capitals on the field colour

   A chip that turns on and off by itself is a button that is selected or not.
   One of a set where only one can be on is a radio, so pass role="radio" and
   group the set with accessibilityRole="radiogroup".

   A chip is named by its words unless the plate names it apart from them, as
   Fig 15 names its Favourites chip "Favourites only"; pass that as name.

   No plate draws a chip disabled since Today's Too warm and Too cold went, so
   disabled is drawn the way Fig 11 draws the segmented control: the rule
   kept, the words grey, and no ink even when on. Pressed shows the
   stylesheet's hover. */
export type ChipKind = 'option' | 'filter' | 'preset';

export function Chip({
  label,
  onPress,
  on = false,
  kind = 'option',
  role = 'toggle',
  icon: Glyph,
  disabled = false,
  name,
}: {
  label: string;
  onPress: () => void;
  on?: boolean;
  kind?: ChipKind;
  role?: 'toggle' | 'radio';
  icon?: Icon;
  disabled?: boolean;
  name?: string;
}) {
  const inked = on && !disabled;
  const colourOf = (pressed: boolean) =>
    disabled ? light.disabled : inked ? light.paper : pressed || kind === 'preset' ? light.ink : light.muted;
  return (
    <Pressable
      accessibilityLabel={name}
      accessibilityRole={role === 'radio' ? 'radio' : 'button'}
      accessibilityState={role === 'radio' ? { checked: on, disabled } : { selected: on, disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={reach(height[kind])}
      style={({ pressed }) => [styles.chip, look[kind], pressed && !inked && touched[kind], inked && styles.on]}
    >
      {({ pressed }) => (
        <>
          {/* only the closet's filter row draws an icon in a chip, at 11 (Fig 15) */}
          {Glyph ? <Glyph color={colourOf(pressed)} size={11} /> : null}
          <Text style={[words[kind], { color: colourOf(pressed) }]}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}

const pill = (token: string) => parseFloat(token);

const height: Record<ChipKind, number> = {
  option: pill(light.pillL),
  filter: pill(light.pillM),
  preset: pill(light.pillM),
};

const styles = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: light.edge },
  on: { backgroundColor: light.ink, borderColor: light.ink },
});

const look = StyleSheet.create({
  option: { height: height.option, paddingHorizontal: 16, backgroundColor: light.field },
  filter: { height: height.filter, paddingHorizontal: 16 },
  preset: { height: height.preset, paddingHorizontal: 12, backgroundColor: light.field },
});

const touched = StyleSheet.create({
  option: { borderColor: light.muted },
  filter: { borderColor: light.muted },
  preset: { backgroundColor: light.track },
});

const caps = { fontFamily: font.semibold, fontSize: 11, textTransform: 'uppercase' } as const;

const words = StyleSheet.create({
  option: { fontFamily: font.medium, fontSize: 13, letterSpacing: 0.065 },
  filter: { ...caps, letterSpacing: 1.43 },
  preset: { ...caps, letterSpacing: 1.32 },
});

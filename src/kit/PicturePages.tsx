import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type ScrollViewInstance, type StyleProp, type ViewStyle } from 'react-native';

import { light } from '../theme/tokens';
import { reach } from './reach';

export type PicturePage = { label: string; content: ReactNode; style?: StyleProp<ViewStyle> };

/* .pd, the 24 a dot is drawn tall; its reach is only up and down, since the
   dots sit side by side (reach.ts) */
const DOT = 24;

/* A PICTURE IN PAGES, SWIPED (.pic-track, .pic-dots): Today's outfit worn and
   its pieces (Fig 08), the editor's cut-out and photograph (Fig 19). It fills
   the box it is put in, over that box's padding, as the plate's track does, and
   each page is the box's full width. The dots are tabs named for their pages,
   in a tab list named `label`, "Picture, 2 pages"; a tab turns the page, and
   only the page showing is read out. `onPage` hears each page that comes to
   show, so the editor's Share sends the one on screen (ADR 0045): a dot's, or
   under a finger the nearest page as the swipe crosses halfway, as it is
   released and as its glide ends, since iOS sends no glide's end for a release
   with no speed. The scroll a dot starts is not a finger's, so it cannot turn
   the page back as it passes through the one it left. */
export function PicturePages({ label, pages, onPage }: { label: string; pages: PicturePage[]; onPage?: (page: number) => void }) {
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const track = useRef<ScrollViewInstance>(null);
  const shown = useRef(0);
  const touched = useRef(false);
  const show = (to: number) => {
    if (to === shown.current) return;
    shown.current = to;
    setPage(to);
    onPage?.(to);
  };
  const near = (x: number) => {
    if (width > 0) show(Math.min(pages.length - 1, Math.max(0, Math.round(x / width))));
  };
  const turn = (to: number) => {
    touched.current = false;
    show(to);
    track.current?.scrollTo({ x: to * width, animated: true });
  };
  return (
    <View style={StyleSheet.absoluteFill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <ScrollView
        ref={track}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        style={StyleSheet.absoluteFill}
        testID="picture-track"
        scrollEventThrottle={16}
        onScrollBeginDrag={() => (touched.current = true)}
        onScroll={(e) => touched.current && near(e.nativeEvent.contentOffset.x)}
        onScrollEndDrag={(e) => near(e.nativeEvent.contentOffset.x)}
        onMomentumScrollEnd={(e) => {
          near(e.nativeEvent.contentOffset.x);
          touched.current = false;
        }}
      >
        {pages.map((p, i) => (
          <View
            key={p.label}
            style={[styles.page, { width }, p.style]}
            accessibilityElementsHidden={i !== page}
            importantForAccessibility={i === page ? 'auto' : 'no-hide-descendants'}
          >
            {p.content}
          </View>
        ))}
      </ScrollView>
      <View accessibilityRole="tablist" accessibilityLabel={label} style={styles.dots}>
        {pages.map((p, i) => (
          <Pressable
            key={p.label}
            accessibilityRole="tab"
            accessibilityLabel={p.label}
            accessibilityState={{ selected: i === page }}
            hitSlop={reach(DOT)}
            onPress={() => turn(i)}
            style={styles.dot}
          >
            <View style={[styles.pip, i === page && styles.on]} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  /* .hero .pic-page: its own 12 inside, the content centred */
  page: { height: '100%', padding: 12, alignItems: 'center', justifyContent: 'center' },
  /* .pic-dots, 16 above the foot; .pd 16 by 24; i 6 round, ink at .2, .7 when on */
  dots: { position: 'absolute', left: 0, right: 0, bottom: 16, flexDirection: 'row', justifyContent: 'center' },
  dot: { width: 16, height: DOT, alignItems: 'center', justifyContent: 'center' },
  pip: { width: 6, height: 6, borderRadius: 3, backgroundColor: light.ink, opacity: 0.2 },
  on: { opacity: 0.7 },
});

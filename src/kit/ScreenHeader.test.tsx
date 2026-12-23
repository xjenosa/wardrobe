import { render, screen, userEvent } from '@testing-library/react-native';
import { StyleSheet, type TextStyle } from 'react-native';

import { drawn } from '../strings/drawn';
import { screens } from '../strings/screens';
import { ScreenHeader } from './ScreenHeader';

it('titles the screen as a header, under its eyebrow', async () => {
  await render(<ScreenHeader eyebrow={drawn.fig06.yourWardrobe} title={screens.closet} />);
  expect(screen.getByRole('header', { name: screens.closet })).toBeOnTheScreen();
  expect(screen.getByText(drawn.fig06.yourWardrobe)).toBeOnTheScreen();
});

/* Every plate but You draws the title row at the page's edge, so the default
   insets nothing. */
it('sets the title row in only when asked, and never the rule', async () => {
  await render(<ScreenHeader title={screens.closet} />);
  const row = screen.getByRole('header', { name: screens.closet }).parent!.parent!;
  expect(row).not.toHaveStyle({ marginHorizontal: 4 });
  await render(<ScreenHeader title={screens.you} inset={4} />);
  const inset = screen.getByRole('header', { name: screens.you }).parent!.parent!;
  expect(inset).toHaveStyle({ marginHorizontal: 4 });
  expect(inset.parent!.children[1]).not.toHaveStyle({ marginHorizontal: 4 });
});

/* The logo and the title share one row, centred on each other (ADR 0036):
   nothing above or below the title's line pushes it off the logo's centre. */
it('sets the logo in the title row, the title centred on it', async () => {
  await render(<ScreenHeader eyebrow={drawn.fig06.yourWardrobe} title={screens.closet} logo />);
  const title = screen.getByRole('header', { name: screens.closet });
  expect(screen.getByTestId('logo').parent).toBe(title.parent);
  expect(title.parent).toHaveStyle({ flexDirection: 'row', alignItems: 'center' });
  const own = StyleSheet.flatten(title.props.style) as TextStyle;
  expect(own.marginTop ?? 0).toBe(own.marginBottom ?? 0);
});

it('draws no way out unless the screen closes', async () => {
  await render(<ScreenHeader title={screens.closet} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('closes from the title row, as You does', async () => {
  const user = userEvent.setup();
  const onClose = jest.fn();
  await render(<ScreenHeader title={screens.you} onClose={onClose} />);
  await user.press(screen.getByRole('button', { name: drawn.fig23.close }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

/* Figs 06 to 12 and 15 end the title row with the profile picture. */
it('opens You from the profile picture at the end of the title row, as Today and the closet do', async () => {
  const user = userEvent.setup();
  const onProfile = jest.fn();
  await render(<ScreenHeader eyebrow={drawn.fig06.yourWardrobe} title={screens.closet} onProfile={onProfile} />);
  const picture = screen.getByRole('button', { name: drawn.fig08.you });
  const row = screen.getByRole('header', { name: screens.closet }).parent!.parent!;
  expect(row.children[row.children.length - 1]).toBe(picture);
  await user.press(picture);
  expect(onProfile).toHaveBeenCalledTimes(1);
});

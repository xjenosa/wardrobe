import { fireEvent, render, screen, userEvent } from '@testing-library/react-native';
import { Text } from 'react-native';

import { PicturePages } from './PicturePages';
import { reach } from './reach';

const pages = [
  { label: 'The cut-out', content: <Text>one</Text> },
  { label: 'Your photograph', content: <Text>two</Text> },
];

/* The dots sit side by side, so a dot reaches the 44 a finger needs only up
   and down, never into its neighbour (reach.ts). */
it('lets each dot reach up and down to 44, and never sideways', async () => {
  await render(<PicturePages label="Picture, 2 pages" pages={pages} />);
  for (const tab of screen.getAllByRole('tab')) {
    expect(tab.props.hitSlop).toEqual(reach(24));
    expect(tab.props.hitSlop).not.toHaveProperty('left');
    expect(tab.props.hitSlop).not.toHaveProperty('right');
  }
});

/* The editor's Share sends the page on screen (ADR 0045), so the pages say
   which one that is however it came to show: a dot, a swipe crossing halfway,
   a glide ending, or a release with no glide at all. Offsets fall between
   pages, so a page rounded down rather than to the nearest is caught. */
const scrolledTo = (x: number) => ({ nativeEvent: { contentOffset: { x, y: 0 } } });

async function drawWide(onPage: jest.Mock) {
  await render(<PicturePages label="Picture, 2 pages" pages={pages} onPage={onPage} />);
  const track = screen.getByTestId('picture-track');
  await fireEvent(track.parent!, 'layout', { nativeEvent: { layout: { width: 300, height: 375 } } });
  return track;
}

it('says which page shows, as a dot turns it and as a swipe settles on one', async () => {
  const onPage = jest.fn();
  const track = await drawWide(onPage);
  const user = userEvent.setup();
  await user.press(screen.getByRole('tab', { name: 'Your photograph' }));
  expect(onPage).toHaveBeenLastCalledWith(1);
  await user.press(screen.getByRole('tab', { name: 'The cut-out' }));
  expect(onPage).toHaveBeenLastCalledWith(0);

  await fireEvent(track, 'scrollBeginDrag', scrolledTo(0));
  await fireEvent(track, 'momentumScrollEnd', scrolledTo(170));
  expect(onPage).toHaveBeenLastCalledWith(1);
  expect(screen.getByRole('tab', { name: 'Your photograph' })).toBeSelected();
});

it('says the page as a swipe crosses halfway, before any glide ends', async () => {
  const onPage = jest.fn();
  const track = await drawWide(onPage);
  await fireEvent(track, 'scrollBeginDrag', scrolledTo(0));
  await fireEvent(track, 'scroll', scrolledTo(140));
  expect(onPage).not.toHaveBeenCalled();
  await fireEvent(track, 'scroll', scrolledTo(160));
  expect(onPage).toHaveBeenLastCalledWith(1);
  expect(screen.getByRole('tab', { name: 'Your photograph' })).toBeSelected();
  await fireEvent(track, 'scroll', scrolledTo(130));
  expect(onPage).toHaveBeenLastCalledWith(0);
});

it('says the page of a release that ends on it with no glide', async () => {
  const onPage = jest.fn();
  const track = await drawWide(onPage);
  await fireEvent(track, 'scrollBeginDrag', scrolledTo(0));
  await fireEvent(track, 'scrollEndDrag', scrolledTo(290));
  expect(onPage).toHaveBeenLastCalledWith(1);
});

/* A dot scrolls the track there itself, and that scroll passes back through
   the page it left; the page it turned to stays the one told. */
it('keeps the page a dot turned to while the track scrolls there', async () => {
  const onPage = jest.fn();
  const track = await drawWide(onPage);
  const user = userEvent.setup();
  await user.press(screen.getByRole('tab', { name: 'Your photograph' }));
  await fireEvent(track, 'scroll', scrolledTo(40));
  expect(onPage).toHaveBeenLastCalledWith(1);
  expect(onPage).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('tab', { name: 'Your photograph' })).toBeSelected();
});

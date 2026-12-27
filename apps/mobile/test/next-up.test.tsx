import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { NextUp, type NextUpItem } from '../src/home/NextUp';

const item = (id: string, extra: Partial<NextUpItem> = {}): NextUpItem => ({
  id,
  groupName: `Group ${id}`,
  title: `Title ${id}`,
  detail: `Detail ${id}`,
  ...extra,
});

describe('NextUp', () => {
  it('renders nothing when there are no items', async () => {
    const { toJSON } = await render(<NextUp items={[]} onOpen={jest.fn()} />);
    expect(toJSON()).toBeNull();
    expect(screen.queryByText('Next up')).toBeNull();
  });

  it('keeps supplied order and caps at three without mutating input', async () => {
    const items = Object.freeze([item('a'), item('b'), item('c'), item('d')]);
    await render(<NextUp items={items} onOpen={jest.fn()} />);

    expect(screen.getByRole('header', { name: 'Next up' })).toBeTruthy();
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.props.accessibilityLabel)).toEqual([
      'Title a, Group a, Detail a',
      'Title b, Group b, Detail b',
      'Title c, Group c, Detail c',
    ]);
    expect(screen.queryByText('Title d')).toBeNull();
    expect(items).toHaveLength(4);
  });

  it('omits the amount when absent or empty', async () => {
    await render(<NextUp items={[item('a'), item('b', { amountLabel: '' })]} onOpen={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Title a, Group a, Detail a' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Title b, Group b, Detail b' })).toBeTruthy();
  });

  it('shows supplied currency labels exactly', async () => {
    const labels = ['R 1 234,50', '$12.00', '\u{1F43E} 40'];
    await render(
      <NextUp
        items={labels.map((amountLabel, i) => item(String(i), { amountLabel }))}
        onOpen={jest.fn()}
      />,
    );

    for (const label of labels) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(
      screen.getByRole('button', { name: 'Title 0, Group 0, Detail 0, R 1 234,50' }),
    ).toBeTruthy();
  });

  it('opens the pressed item by id', async () => {
    const onOpen = jest.fn();
    await render(
      <NextUp items={[item('a'), item('b', { amountLabel: '$5.00' })]} onOpen={onOpen} />,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Title b, Group b, Detail b, $5.00' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith('b');
  });
});

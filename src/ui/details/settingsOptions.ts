import type { Image } from '@expo/ui/swift-ui';
import type { ComponentProps } from 'react';

type Icon = NonNullable<ComponentProps<typeof Image>['systemName']>;

/** The symbols a list can have, in the order of the icon grid. */
export const LIST_ICONS: readonly Icon[] = [
  'list.bullet', 'bookmark.fill', 'mappin', 'gift.fill', 'birthday.cake.fill',
  'graduationcap.fill', 'backpack.fill', 'pencil', 'doc.fill', 'book.fill',
  'cart.fill', 'basket.fill', 'fork.knife', 'cup.and.saucer.fill', 'wineglass.fill',
  'house.fill', 'building.2.fill', 'briefcase.fill', 'hammer.fill', 'wrench.fill',
  'airplane', 'car.fill', 'bicycle', 'figure.walk', 'heart.fill',
  'pawprint.fill', 'leaf.fill', 'music.note', 'gamecontroller.fill', 'star.fill',
];

/** The colours of lists and boards, with their spoken names. */
export const LIST_SWATCHES: readonly (readonly [name: string, hex: string])[] = [
  ['Red', '#FF3B30'], ['Orange', '#FF9500'], ['Yellow', '#FFCC00'], ['Green', '#34C759'],
  ['Mint', '#00C7BE'], ['Blue', '#007AFF'], ['Indigo', '#5856D6'], ['Pink', '#FF2D55'],
  ['Purple', '#AF52DE'], ['Brown', '#A2845E'], ['Gray', '#8E8E93'], ['Rose', '#D6A9A1'],
];

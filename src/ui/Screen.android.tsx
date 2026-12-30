import { AnimatedVisibility, Box, Column, EnterTransition, ExitTransition, Surface, Text, TopAppBar } from '@expo/ui/jetpack-compose';
import { align, fillMaxSize, fillMaxWidth, imePadding, padding, semantics, tween, weight } from '@expo/ui/jetpack-compose/modifiers';
import type { ReactNode } from 'react';

import { spoken, systemBarsPadding } from '../../modules/forgor-compose';
import { BarButton } from './components/BarButton';
import { useColors } from './theme';

// Not `graphicsLayer` with an `animated` alpha: `@expo/ui` 58 ignores every value of it on Android.
const FADE_IN = EnterTransition.fadeIn({ animationSpec: tween({ durationMillis: 150 }) });
const FADE_OUT = ExitTransition.fadeOut({ animationSpec: tween({ durationMillis: 150 }) });

/**
 * A screen: the top bar, the content below it, and the + button above both, clear of the system bars and
 * the keyboard. The content fills the rest and should end with room for the navigation bar
 * (`ScreenEnd`, or `systemBarsPadding({ bottom: true })`), because it scrolls behind it.
 */
export function Screen({ title, spokenTitle, titleVisible = true, onBack, actions, search, children, floating, bottom }: {
  title: string;
  /** What TalkBack says instead, if `title` is short for something. */
  spokenTitle?: string;
  /** Off while the title still shows as the content's first row (`useTitleInBar`). It fades. */
  titleVisible?: boolean;
  /** Shows the back arrow (testID `screen-back`). The system's Back is the navigation's own. */
  onBack?(): void;
  /** At the end of the bar: `BarButton`s, a `Menu`, a text button. */
  actions?: ReactNode;
  /** Takes the place of the whole bar while searching: a `BottomSearchField`. */
  search?: ReactNode;
  children: ReactNode;
  /** The + button: an `AddBubble`. */
  floating?: ReactNode;
  /** A bar below the content, which keeps clear of the navigation bar itself. */
  bottom?: ReactNode;
}) {
  const { surface, surfaceContainer, onSurface, onSurfaceVariant } = useColors();
  return (
    <Surface color={surface} contentColor={onSurface} modifiers={[fillMaxSize()]}>
      <Column modifiers={[fillMaxSize()]}>
        {search ? <Box modifiers={[fillMaxWidth(), systemBarsPadding({ top: true })]}>{search}</Box> : (
          <TopAppBar colors={{
            containerColor: surface, titleContentColor: onSurface, navigationIconContentColor: onSurface,
            actionIconContentColor: onSurfaceVariant,
          }}>
            <TopAppBar.Title>
              <AnimatedVisibility visible={titleVisible} enterTransition={FADE_IN} exitTransition={FADE_OUT}>
                <Text maxLines={1} overflow="ellipsis" style={{ typography: 'titleLarge' }} modifiers={[
                  spoken({ heading: true }), ...(spokenTitle ? [semantics({ contentDescription: spokenTitle })] : []),
                ]}>
                  {title}
                </Text>
              </AnimatedVisibility>
            </TopAppBar.Title>
            {onBack ? (
              <TopAppBar.NavigationIcon>
                <BarButton icon="chevron.left" label="Back" testID="screen-back" onPress={onBack} />
              </TopAppBar.NavigationIcon>
            ) : null}
            {actions ? <TopAppBar.Actions>{actions}</TopAppBar.Actions> : null}
          </TopAppBar>
        )}
        <Box modifiers={[weight(1), fillMaxWidth(), imePadding()]}>
          {children}
          {floating ? (
            <Box modifiers={[align('bottomEnd'), systemBarsPadding({ bottom: true }), padding(16, 16, 16, 16)]}>{floating}</Box>
          ) : null}
        </Box>
        {bottom ? <Surface color={surfaceContainer} contentColor={onSurface} modifiers={[fillMaxWidth()]}>{bottom}</Surface> : null}
      </Column>
    </Surface>
  );
}

/** Room for the navigation bar, as the last row of what scrolls. */
export function ScreenEnd() {
  return <Box modifiers={[fillMaxWidth(), padding(0, 24, 0, 0), systemBarsPadding({ bottom: true })]} />;
}

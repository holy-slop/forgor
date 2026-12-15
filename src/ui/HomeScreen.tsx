import {
  Button,
  HStack,
  Image,
  List,
  NavigationLink,
  ProgressView,
  Section,
  Spacer,
  Text,
  Toolbar,
} from '@expo/ui/swift-ui';
import {
  font,
  foregroundStyle,
  listRowSeparator,
  navigationTitle,
  padding,
  refreshable,
} from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import type { TaskListInfo } from '../data/caldav';
import type { DeckBoard } from '../data/deck';

export interface HomeData {
  lists: TaskListInfo[];
  boards: DeckBoard[];
  listsError?: string;
  deckError?: string;
  loading: boolean;
}

const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });

/** Reminders-style section heading: large, bold, primary colour (white in dark mode). */
function Heading({ children }: { children: string }) {
  return <Text modifiers={[font({ textStyle: 'title2', weight: 'bold' }), foregroundStyle('primary')]}>{children}</Text>;
}

type SymbolName = NonNullable<ComponentProps<typeof Image>['systemName']>;

function Row({ title, color, detail, icon }: { title: string; color?: string; detail?: string; icon: SymbolName }) {
  return (
    // Icon 25 pt (was 20); the row grows with it.
    <HStack spacing={14} modifiers={[padding({ vertical: 4 }), listRowSeparator('hidden')]}>
      <Image systemName={icon} size={25} color={color || '#007AFF'} />
      <Text>{title}</Text>
      <Spacer />
      {detail ? <Text modifiers={[font({ size: 15 }), secondary]}>{detail}</Text> : null}
    </HStack>
  );
}

/** CalDAV task lists and Deck boards. Values pushed on the stack: "tasks:<url>", "deck:<id>". */
export function HomeScreen({
  data,
  onRefresh,
  signOutLabel,
  onSignOut,
  showSpikes = false,
}: {
  data: HomeData;
  onRefresh: () => Promise<void>;
  signOutLabel: string;
  onSignOut: () => void;
  /** R1 spike entry (demo mode only, throwaway branch). */
  showSpikes?: boolean;
}) {
  return (
    <Toolbar modifiers={[navigationTitle('Lists')]}>
      <List modifiers={[refreshable(onRefresh)]}>
        <Section header={<Heading>My Lists</Heading>}>
          {data.loading && data.lists.length === 0 ? <ProgressView /> : null}
          {data.listsError ? <Text modifiers={[foregroundStyle('red')]}>{data.listsError}</Text> : null}
          {data.lists.map((l) => (
            <NavigationLink key={l.url} value={`tasks:${l.url}`}>
              <Row
                title={l.displayName}
                color={l.color}
                icon="list.bullet.circle.fill"
                detail={l.writable ? 'editable' : 'read-only'}
              />
            </NavigationLink>
          ))}
        </Section>
        <Section header={<Heading>My Decks</Heading>}>
          {data.deckError ? <Text modifiers={[secondary]}>{data.deckError}</Text> : null}
          {!data.loading && !data.deckError && data.boards.length === 0 ? (
            <Text modifiers={[secondary]}>No boards</Text>
          ) : null}
          {data.boards.map((b) => (
            <NavigationLink key={b.id} value={`deck:${b.id}`}>
              <Row
                title={b.title}
                color={b.color ? `#${b.color}` : undefined}
                icon="rectangle.stack.fill"
                detail="read-only"
              />
            </NavigationLink>
          ))}
        </Section>
        {showSpikes ? (
          <Section header={<Heading>Spikes</Heading>}>
            <NavigationLink value="r1:editor">
              <Row title="Rich-text editor (R1)" icon="textformat" detail="demo" />
            </NavigationLink>
          </Section>
        ) : null}
        <Section>
          <Button label={signOutLabel} role="destructive" onPress={onSignOut} testID="sign-out" />
        </Section>
      </List>
    </Toolbar>
  );
}

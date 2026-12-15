import { Button, List, Menu, Picker, Section, Text, TabView, Toggle, Toolbar, ToolbarItem, VStack, ZStack } from '@expo/ui/swift-ui';
import {
  frame,
  navigationTitle,
  pickerStyle,
  tabViewStyle,
  tag,
  toolbarTitleDisplayMode,
  listStyle,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import { AddBubble, CardRow, MoveSheet, PageHeader, StackList, useBoard } from './pageParts';

/** R2 prototype A: one SwiftUI TabView (page style), one List per stack. */
export function KanbanTabsScreen() {
  const [view, setView] = useState<'list' | 'columns'>('columns');
  const [page, setPage] = useState(0);
  const [largeTitle, setLargeTitle] = useState(false);
  const { stacks, stackRefs, moveId, setMoveId, follow, setFollow, actions, refreshes } = useBoard(setPage);

  return (
    <Toolbar modifiers={[navigationTitle('Spike Board'), toolbarTitleDisplayMode(largeTitle ? 'large' : 'inline')]}>
      <ZStack alignment="bottomTrailing">
        {view === 'columns' ? (
          <VStack spacing={0}>
            <PageHeader stacks={stacks} page={page} onPage={setPage} refreshes={refreshes} />
            <TabView
              testID="pager"
              selection={String(page)}
              onSelectionChange={(v) => setPage(Number(v))}
              modifiers={[tabViewStyle({ type: 'page', indexDisplayMode: 'never' }), frame({ maxHeight: Infinity })]}>
              {stacks.map((s, i) => (
                <TabView.Tab key={s.id} value={String(i)} label={s.title}>
                  <StackList stack={s} stacks={stackRefs} actions={actions} />
                </TabView.Tab>
              ))}
            </TabView>
          </VStack>
        ) : (
          <List modifiers={[listStyle('plain')]}>
            {stacks.map((s) => (
              <Section key={s.id} title={`${s.title} (${s.cards.length})`}>
                {s.cards.map((c) => (
                  <CardRow key={c.id} card={c} stacks={stackRefs} actions={actions} />
                ))}
              </Section>
            ))}
          </List>
        )}
        {view === 'columns' ? <AddBubble onPress={() => actions.add(stacks[page].id)} /> : null}
        <MoveSheet cardId={moveId} stacks={stacks} onPick={actions.moveTo} onClose={() => setMoveId(null)} />
      </ZStack>
      <Toolbar.Content>
        <ToolbarItem placement="principal">
          <Picker
            testID="view-switch"
            selection={view}
            onSelectionChange={(v: 'list' | 'columns') => setView(v)}
            modifiers={[pickerStyle('segmented'), frame({ width: 190 })]}>
            <Text modifiers={[tag('list')]}>List</Text>
            <Text modifiers={[tag('columns')]}>Columns</Text>
          </Picker>
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <Menu label="More" systemImage="ellipsis" testID="more-menu">
            <Toggle label="Large title" isOn={largeTitle} onIsOnChange={setLargeTitle} />
            <Toggle label="Follow moved card" isOn={follow} onIsOnChange={setFollow} />
            <Button label="Jump to last stack" onPress={() => setPage(stacks.length - 1)} />
          </Menu>
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}

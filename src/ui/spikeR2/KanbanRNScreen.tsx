import type React from "react";
import { Host, Menu, RNHostView, Toggle, Toolbar, ToolbarItem } from '@expo/ui/swift-ui';
import { navigationTitle, toolbarTitleDisplayMode } from '@expo/ui/swift-ui/modifiers';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { AddBubble, MoveSheet, PageHeader, StackList, useBoard } from './pageParts';

/** R2 fallback B: RN horizontal paging ScrollView, one @expo/ui Host (with a List) per stack. */
export function KanbanRNScreen() {
  const { width } = useWindowDimensions();
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [page, setPageState] = useState(0);
  const setPage = useCallback(
    (i: number) => {
      setPageState(i);
      scroller.current?.scrollTo({ x: i * width, animated: true });
    },
    [width]
  );
  const { stacks, stackRefs, moveId, setMoveId, follow, setFollow, actions, refreshes } = useBoard(setPage);
  const onEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) =>
    setPageState(Math.round(e.nativeEvent.contentOffset.x / width));

  return (
    <Toolbar modifiers={[navigationTitle('Spike Board (RN)'), toolbarTitleDisplayMode('inline')]}>
      <RNHostView>
        <View style={{ flex: 1 }}>
          <Host matchContents={{ vertical: true }} style={{ width }}>
            <PageHeader stacks={stacks} page={page} onPage={setPage} refreshes={refreshes} />
          </Host>
          <ScrollView
            ref={scroller}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={onEnd}
            style={{ flex: 1 }}>
            {stacks.map((s) => (
              <Host key={s.id} style={{ width, flex: 1 }}>
                <StackList stack={s} stacks={stackRefs} actions={actions} />
              </Host>
            ))}
          </ScrollView>
          <Host matchContents style={{ position: 'absolute', right: 0, bottom: 0 }}>
            <AddBubble onPress={() => actions.add(stacks[page].id)} />
          </Host>
          <Host matchContents style={{ position: 'absolute', left: 0, bottom: 0 }}>
            <MoveSheet cardId={moveId} stacks={stacks} onPick={actions.moveTo} onClose={() => setMoveId(null)} />
          </Host>
        </View>
      </RNHostView>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <Menu label="More" systemImage="ellipsis" testID="more-menu">
            <Toggle label="Follow moved card" isOn={follow} onIsOnChange={setFollow} />
          </Menu>
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}

import {
  Alert, BottomSheet, Button, HStack, NavigationStack, ScrollView, Spacer, Text, Toolbar, ToolbarItem, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, interactiveDismissDisabled, navigationTitle, padding,
  presentationDetents, toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useRef, useState } from 'react';

import { rowChrome, secondaryText } from '../../ui/theme';
import {
  chooseEditorMode, DescriptionEditor, type DescriptionEditorRef, type DescriptionEditorMode,
  MarkdownDescriptionField, type MarkdownDescriptionFieldRef,
} from './editor';

interface Document {
  markdown: string;
  docKey: string;
}

function Editing({ document, mode, finish }: {
  document: Document;
  mode: DescriptionEditorMode;
  finish: (value?: string) => void;
}) {
  const rich = useRef<DescriptionEditorRef>(null);
  const plain = useRef<MarkdownDescriptionFieldRef>(null);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const checking = useRef(false);

  async function check(save: boolean) {
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    try {
      // Cancel also flushes, including a keystroke still behind the DOM throttle.
      const result = await (plain.current ?? rich.current)?.decideSave();
      if (!result || result.reason === 'not-loaded') {
        if (save) setRetry(true);
        else setDiscard(true);
      } else if (result.write && !save) setDiscard(true);
      else finish(result.write ? result.markdown : undefined);
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  return (
    <NavigationStack modifiers={[presentationDetents(['large']), interactiveDismissDisabled()]}>
      <Toolbar modifiers={[navigationTitle(mode === 'rich' ? 'Description' : 'Markdown'), toolbarTitleDisplayMode('inline')]}>
        <ZStack>
          <VStack spacing={0}>
            {retry ? <Text modifiers={[secondaryText]}>Editor unavailable. Try saving again.</Text> : null}
            {mode === 'rich' ? (
              <DescriptionEditor {...document} ref={rich} layout="fullscreen" toolbar="web"
                placeholder="Description" onDirtyChange={setDirty} />
            ) : (
              <ScrollView modifiers={[padding({ all: 16 })]}>
                <MarkdownDescriptionField {...document} ref={plain} autoFocus placeholder="Description"
                  onDirtyChange={setDirty} />
              </ScrollView>
            )}
          </VStack>
          <Alert title="Discard changes?" isPresented={discard} onIsPresentedChange={setDiscard}>
            <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
            <Alert.Actions>
              <Button label="Keep Editing" role="cancel" testID="keep-description"
                modifiers={[accessibilityLabel('Keep editing')]} onPress={() => setDiscard(false)} />
              <Button label="Discard" role="destructive" testID="discard-description"
                modifiers={[accessibilityLabel('Discard description changes')]} onPress={() => finish()} />
            </Alert.Actions>
          </Alert>
        </ZStack>
        <Toolbar.Content>
          <ToolbarItem placement="cancellationAction">
            <Button label="Cancel" testID="cancel-description" onPress={() => void check(false)}
              modifiers={[accessibilityLabel('Cancel description editing'), disabled(busy)]} />
          </ToolbarItem>
          <ToolbarItem placement="confirmationAction">
            <Button label="Save" testID="save-description" onPress={() => void check(true)}
              modifiers={[accessibilityLabel('Save description'), disabled(!dirty || busy)]} />
          </ToolbarItem>
        </Toolbar.Content>
      </Toolbar>
    </NavigationStack>
  );
}

export function CardDescription({ markdown, docKey, save }: Document & { save: (value: string) => void }) {
  // Freeze the baseline across optimistic updates and temporary ID resolution.
  const [editing, setEditing] = useState<{ document: Document; mode: DescriptionEditorMode }>();
  function open(mode: DescriptionEditorMode) {
    setEditing({ document: { markdown, docKey }, mode });
  }
  return (
    <VStack alignment="leading" spacing={10} modifiers={[...rowChrome(10), buttonStyle('borderless')]}>
      <HStack>
        {markdown ? <Text modifiers={[font({ textStyle: 'headline' })]}>Description</Text> : null}
        {markdown ? <Spacer /> : null}
        <Button label={markdown ? 'Edit' : 'Add Description'} testID="edit-description"
          modifiers={[accessibilityLabel(markdown ? 'Edit description' : 'Add description')]}
          onPress={() => open(chooseEditorMode(markdown))} />
        {!markdown ? <Spacer /> : null}
        <Button label="Edit as Markdown" testID="edit-markdown" modifiers={[accessibilityLabel('Edit as Markdown')]}
          onPress={() => open('markdown')} />
      </HStack>
      {markdown ? (
        <DescriptionEditor key={markdown} markdown={markdown} docKey={docKey} editable={false} layout="inline" />
      ) : null}
      <BottomSheet isPresented={!!editing} onIsPresentedChange={shown => { if (!shown) setEditing(undefined); }}>
        {editing ? <Editing {...editing} finish={value => {
          if (value !== undefined) save(value);
          setEditing(undefined);
        }} /> : null}
      </BottomSheet>
    </VStack>
  );
}

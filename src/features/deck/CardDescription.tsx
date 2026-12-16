import {
  Alert, Button, HStack, ScrollView, Spacer, Text, Toolbar, ToolbarItem, VStack, ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, navigationTitle, padding,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useImperativeHandle, useRef, useState } from 'react';

import type { DeckBoardController } from '../../data/deck';
import { rowChrome, secondaryText } from '../../ui/theme';
import {
  chooseEditorMode, DescriptionEditor, type DescriptionEditorRef, type DescriptionEditorMode,
  MarkdownDescriptionField, type MarkdownDescriptionFieldRef,
} from './editor';

interface Document {
  markdown: string;
  docKey: string;
}

interface Session {
  document: Document;
  mode: DescriptionEditorMode;
  resume: boolean;
  save: (markdown: string) => void;
}

export type OpenDescription = (session: Session) => void;

// Keep the controlled stack path unchanged until Cancel/Back has flushed
// the editor and the user has confirmed any discard.
export function useDescriptionNavigation(path: string[], setPath: (path: string[]) => void) {
  const [session, setSession] = useState<Session>();
  const cancel = useRef<() => void>(null);
  const open: OpenDescription = next => {
    setSession(next);
    setPath([...path, 'description']);
  };
  function onPathChange(next: string[]) {
    if (path.at(-1) === 'description') {
      if (next.length < path.length) cancel.current?.();
      return;
    }
    setPath(next);
  }
  const editor = session ? (
    <Editing {...session} ref={cancel} finish={value => {
      if (value !== undefined) session.save(value);
      setSession(undefined);
      setPath(path.slice(0, -1));
    }} />
  ) : null;
  return { open, onPathChange, editor };
}

function Editing({ document, mode, resume, finish, ref }: {
  ref: React.Ref<() => void>;
  resume: boolean;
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
      else finish(result.write ? result.markdown : save && resume ? document.markdown : undefined);
    } catch {
      if (save) setRetry(true);
      else setDiscard(true);
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  useImperativeHandle(ref, () => () => void check(false));

  return (
    <Toolbar modifiers={[navigationTitle(mode === 'rich' ? 'Description' : 'Markdown'), toolbarTitleDisplayMode('inline')]}>
      <ZStack>
        <VStack spacing={0}>
          {retry ? <Text modifiers={[secondaryText]}>Editor unavailable. Try saving again.</Text> : null}
          {mode === 'rich' ? (
            <DescriptionEditor {...document} ref={rich} layout="fullscreen"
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
            modifiers={[accessibilityLabel('Save description'), disabled((!dirty && !resume) || busy)]} />
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}

export function CardDescription({ controller, id, open, large }: {
  large?: boolean;
  controller: DeckBoardController; id: number; open: OpenDescription;
}) {
  const Actions = large ? VStack : HStack;
  const markdown = controller.card(id)?.description ?? '';
  const docKey = controller.boardId + ':' + id;
  const draft = controller.descriptionDraft(id);
  function edit(plain: boolean) {
    const source = draft?.markdown ?? markdown;
    const mode = plain ? 'markdown' : chooseEditorMode(source);
    open({
      document: { markdown: source, docKey }, mode, resume: !!draft,
      save: value => controller.saveDescription(id, {
        original: draft?.original ?? markdown, markdown: value, plain: mode === 'markdown',
      }),
    });
  }
  return (
    <VStack alignment="leading" spacing={10} modifiers={[...rowChrome(10), buttonStyle('borderless')]}>
      {draft ? draft.pending ? <Text>Saving description…</Text> : (
        <>
          <Text>Couldn’t save description. Your draft is available.</Text>
          <Actions>
            <Button label="Resume Draft" testID="resume-description" onPress={() => edit(draft.plain)}
              modifiers={[accessibilityLabel('Resume description draft')]} />
            <Button label="Discard Draft" role="destructive" testID="discard-description-draft"
              onPress={() => controller.discardDescription(id)}
              modifiers={[accessibilityLabel('Discard description draft')]} />
          </Actions>
        </>
      ) : <Actions>
        {markdown ? <Text modifiers={[font({ textStyle: 'headline' })]}>Description</Text> : null}
        {!large && markdown ? <Spacer /> : null}
        <Button label={markdown ? 'Edit' : 'Add Description'} testID="edit-description"
          modifiers={[accessibilityLabel(markdown ? 'Edit description' : 'Add description')]}
          onPress={() => edit(false)} />
        {!large && !markdown ? <Spacer /> : null}
        <Button label="Edit as Markdown" testID="edit-markdown" modifiers={[accessibilityLabel('Edit as Markdown')]}
          onPress={() => edit(true)} />
      </Actions>}
      {markdown ? (
        <DescriptionEditor key={markdown} markdown={markdown} docKey={docKey} editable={false} layout="inline" />
      ) : null}
    </VStack>
  );
}

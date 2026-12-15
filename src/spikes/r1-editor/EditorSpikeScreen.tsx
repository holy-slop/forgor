/**
 * R1 spike screens (demo mode only, never merged): the TipTap DOM editor inside @expo/ui SwiftUI.
 *
 * - `r1:editor`: a Form with a title field and the editor inline (approach A), plus a debug section
 *   (dirty flag, load time, Save -> diff against the stored Markdown) and options.
 * - `r1:full:<sampleId>`: the editor as the whole destination (approach B), toolbar above the
 *   keyboard (web) plus a native SwiftUI keyboard toolbar to see whether it shows for a WebView.
 *
 * "Save" only updates an in-memory copy; nothing goes to a server.
 */
import {
  Button,
  Form,
  HStack,
  NavigationLink,
  Picker,
  RNHostView,
  Section,
  Text,
  TextField,
  Toggle,
  Toolbar,
  ToolbarItem,
  useNativeState,
} from '@expo/ui/swift-ui';
import {
  font,
  foregroundStyle,
  navigationTitle,
  pickerStyle,
  tag,
  textInputAutocapitalization,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import * as WebBrowser from 'expo-web-browser';
import { useRef, useState } from 'react';
import { Alert, View } from 'react-native';

import { decideSave } from './dirty';
import { formatDiff } from './diff';
import MarkdownEditorDom, { type EditorReadyInfo, type MarkdownEditorRef } from './MarkdownEditorDom';
import { SAMPLES } from './samples';

/** The "server" copy of each sample's description (in memory, per app run). */
const stored = new Map(SAMPLES.map((s) => [s.id, s.markdown]));
const titleOf = (id: string) => SAMPLES.find((s) => s.id === id)?.title ?? id;

const secondary = foregroundStyle({ type: 'hierarchical', style: 'secondary' });
const mono = font({ design: 'monospaced', size: 12 });

function promptLink(current: string): Promise<string | null> {
  return new Promise((resolve) => {
    Alert.prompt(
      current ? 'Edit link' : 'Add link',
      'Leave empty to remove the link.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        { text: 'OK', onPress: (value?: string) => resolve((value ?? '').trim()) },
      ],
      'plain-text',
      current,
      'url'
    );
  });
}

/** Load/dirty/save state for one sample, shared by both screens. */
function useEditorSession(sampleId: string) {
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState<EditorReadyInfo | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [result, setResult] = useState<string>('');
  const original = stored.get(sampleId) ?? '';

  return {
    original,
    docKey: `${sampleId}#${version}`,
    ready,
    dirty,
    result,
    onReady: async (info: EditorReadyInfo) => {
      setReady(info);
      setCurrent(info.baseline);
      setDirty(false);
    },
    onChange: async (markdown: string, isDirty: boolean) => {
      setCurrent(markdown);
      setDirty(isDirty);
    },
    save: () => {
      const decision = decideSave(original, ready?.baseline ?? null, current);
      if (!decision.write) {
        setResult(`Nothing to write (${decision.reason}). Stored text kept byte-for-byte.`);
        return;
      }
      stored.set(sampleId, decision.markdown);
      setResult(`Wrote ${decision.markdown.length} chars. Diff against the stored text:\n${formatDiff(original, decision.markdown) || '(no line changes)'}`);
      // Like a real save: reload from the "server" copy, which takes a new baseline.
      setVersion((v) => v + 1);
    },
  };
}

const openLink = async (href: string) => {
  await WebBrowser.openBrowserAsync(href);
};

export function EditorSpikeRoute({ value }: { value: string }) {
  if (value.startsWith('r1:full:')) return <FullScreenEditor sampleId={value.slice('r1:full:'.length)} />;
  return <InlineEditorScreen />;
}

function InlineEditorScreen() {
  const [sampleId, setSampleId] = useState(SAMPLES[0].id);
  const [readOnly, setReadOnly] = useState(false);
  const [sizing, setSizing] = useState<'manual' | 'matchContents'>('manual');
  const [height, setHeight] = useState(44);
  const [focused, setFocused] = useState(false);
  const editor = useRef<MarkdownEditorRef>(null);
  const session = useEditorSession(sampleId);

  return (
    <Toolbar modifiers={[navigationTitle('Editor spike'), toolbarTitleDisplayMode('inline')]}>
      <Form>
        <Section title="Card">
          <TitleField key={sampleId} initial={titleOf(sampleId)} />
        </Section>
        <Section title={readOnly ? 'Description (read-only)' : 'Description'}>
          {/* key: switching the sizing mode needs a fresh WebView (matchContents is read on mount). */}
          <RNHostView key={`${sizing}`} matchContents={{ vertical: true }}>
            <View style={{ width: '100%', height: sizing === 'manual' ? height : undefined }}>
              <MarkdownEditorDom
                ref={editor}
                markdown={session.original}
                docKey={session.docKey}
                editable={!readOnly}
                layout="inline"
                showToolbar
                placeholder="Add a description"
                onReady={session.onReady}
                onChange={session.onChange}
                onContentHeight={async (h) => setHeight(Math.max(44, h))}
                onFocusChange={async (f) => setFocused(f)}
                onOpenLink={openLink}
                onRequestLink={promptLink}
                dom={
                  sizing === 'manual'
                    ? { scrollEnabled: false, style: { height }, containerStyle: { width: '100%', height } }
                    : { matchContents: true, scrollEnabled: false, containerStyle: { width: '100%' } }
                }
              />
            </View>
          </RNHostView>
        </Section>
        <Section title="Debug">
          <Text modifiers={[secondary, font({ size: 13 })]}>
            {`${session.ready ? `loaded in ${session.ready.loadMs} ms` : 'loading…'} · ${session.dirty ? 'DIRTY' : 'clean'} · ${focused ? 'focused' : 'not focused'} · height ${height}`}
          </Text>
          <Button label="Save" systemImage="square.and.arrow.down" onPress={session.save} testID="r1-save" />
          {session.result ? <Text modifiers={[mono]}>{session.result}</Text> : null}
          <Button label="Bold (native → DOM ref)" onPress={() => editor.current?.run('bold')} testID="r1-native-bold" />
        </Section>
        <Section title="Options">
          <Picker
            label="Sample"
            selection={sampleId}
            onSelectionChange={(id: string) => setSampleId(id)}
            modifiers={[pickerStyle('menu')]}>
            {SAMPLES.map((s) => (
              <Text key={s.id} modifiers={[tag(s.id)]}>
                {s.title}
              </Text>
            ))}
          </Picker>
          <Toggle label="Read-only" isOn={readOnly} onIsOnChange={setReadOnly} testID="r1-readonly" />
          <Picker
            label="WebView sizing"
            selection={sizing}
            onSelectionChange={(v: 'manual' | 'matchContents') => setSizing(v)}
            modifiers={[pickerStyle('menu')]}>
            <Text modifiers={[tag('manual')]}>Manual (ResizeObserver)</Text>
            <Text modifiers={[tag('matchContents')]}>dom.matchContents</Text>
          </Picker>
          <OpenFullScreen sampleId={sampleId} />
        </Section>
      </Form>
    </Toolbar>
  );
}

function TitleField({ initial }: { initial: string }) {
  const text = useNativeState(initial);
  return (
    <TextField
      text={text}
      placeholder="Title"
      axis="vertical"
      modifiers={[textInputAutocapitalization('never'), font({ textStyle: 'title3', weight: 'semibold' })]}
    />
  );
}

function OpenFullScreen({ sampleId }: { sampleId: string }) {
  // Pushes the value onto the app's NavigationStack path; Root renders EditorSpikeRoute for it.
  return (
    <NavigationLink value={`r1:full:${sampleId}`}>
      <Text>Open full-screen editor</Text>
    </NavigationLink>
  );
}

function FullScreenEditor({ sampleId }: { sampleId: string }) {
  const editor = useRef<MarkdownEditorRef>(null);
  const session = useEditorSession(sampleId);
  const [webToolbar, setWebToolbar] = useState(true);

  return (
    <Toolbar modifiers={[navigationTitle(titleOf(sampleId)), toolbarTitleDisplayMode('inline')]}>
      <RNHostView>
        <View style={{ flex: 1 }}>
          <MarkdownEditorDom
            ref={editor}
            markdown={session.original}
            docKey={session.docKey}
            editable
            layout="fullscreen"
            showToolbar={webToolbar}
            placeholder="Add a description"
            onReady={session.onReady}
            onChange={session.onChange}
            onContentHeight={async () => {}}
            onFocusChange={async () => {}}
            onOpenLink={openLink}
            onRequestLink={promptLink}
            dom={{ style: { flex: 1 }, containerStyle: { flex: 1 } }}
          />
        </View>
      </RNHostView>
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <Button
            label={session.dirty ? 'Save' : 'Saved'}
            onPress={() => {
              session.save();
              editor.current?.blur();
            }}
            testID="r1-full-save"
          />
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <Toggle label="Web toolbar" isOn={webToolbar} onIsOnChange={setWebToolbar} />
        </ToolbarItem>
        {/* Does SwiftUI's keyboard toolbar appear when the focused view is a WKWebView? */}
        <ToolbarItem placement="keyboard">
          <HStack spacing={16}>
            <Button label="B" onPress={() => editor.current?.run('bold')} />
            <Button label="I" onPress={() => editor.current?.run('italic')} />
            <Button label="List" onPress={() => editor.current?.run('bulletList')} />
            <Button label="Task" onPress={() => editor.current?.run('taskList')} />
          </HStack>
        </ToolbarItem>
        <ToolbarItem placement="bottomBar">
          <Text modifiers={[font({ size: 12 }), secondary]}>{session.result ? session.result.split('\n')[0] : session.dirty ? 'Edited' : 'No changes'}</Text>
        </ToolbarItem>
      </Toolbar.Content>
    </Toolbar>
  );
}

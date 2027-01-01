import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Plus,
  Quote,
  Table2,
  Trash2,
  Unlink,
} from 'lucide-react';
import { useEditorState } from '@tiptap/react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { Editor } from '@tiptap/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isSafeRichTextHref } from './richTextDocument';

interface RichTextToolbarProps {
  readonly editor: Editor;
  readonly disabled: boolean;
  readonly locked?: boolean;
  readonly ariaLabel: string;
  readonly toolbarEnd?: ReactNode;
  readonly onChooseImage?: () => void;
  readonly linkDialogEscapeScopeRef?: RefObject<HTMLDivElement | null>;
  readonly linkDialogOpen?: boolean;
  readonly onLinkDialogOpenChange?: (open: boolean, restoreFocus?: boolean) => void;
}

export function RichTextToolbar({
  editor,
  disabled,
  locked = false,
  ariaLabel,
  toolbarEnd,
  onChooseImage,
  linkDialogEscapeScopeRef,
  linkDialogOpen: controlledLinkDialogOpen,
  onLinkDialogOpenChange,
}: RichTextToolbarProps) {
  const [uncontrolledLinkDialogOpen, setUncontrolledLinkDialogOpen] = useState(false);
  const linkDialogOpen = controlledLinkDialogOpen ?? uncontrolledLinkDialogOpen;
  const [href, setHref] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);

  const updateLinkDialogOpen = useCallback(
    (open: boolean, restoreFocus = false) => {
      setUncontrolledLinkDialogOpen(open);
      onLinkDialogOpenChange?.(open, restoreFocus);
    },
    [onLinkDialogOpenChange]
  );

  const toolbarState = useEditorState({
    editor,
    selector: ({ editor: currentEditor }) => ({
      bold: currentEditor.isActive('bold'),
      italic: currentEditor.isActive('italic'),
      heading1: currentEditor.isActive('heading', { level: 1 }),
      heading2: currentEditor.isActive('heading', { level: 2 }),
      heading3: currentEditor.isActive('heading', { level: 3 }),
      bulletList: currentEditor.isActive('bulletList'),
      orderedList: currentEditor.isActive('orderedList'),
      link: currentEditor.isActive('link'),
      codeBlock: currentEditor.isActive('codeBlock'),
      blockquote: currentEditor.isActive('blockquote'),
      table: currentEditor.isActive('table'),
    }),
  });
  const linkActive = toolbarState.link;

  function openLinkDialog() {
    if (disabled || locked) return;
    setHref(String(editor.getAttributes('link').href ?? ''));
    setLinkError(null);
    updateLinkDialogOpen(true);
  }

  useEffect(() => {
    if (linkDialogOpen) linkInputRef.current?.focus();
  }, [linkDialogOpen]);

  useLayoutEffect(() => {
    const scope = linkDialogEscapeScopeRef?.current;
    if (!scope || !linkDialogOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || disabled || locked) return;

      const targetIsInLinkDialog =
        event.target instanceof Element && event.target.closest('.rich-text-link-dialog') !== null;
      updateLinkDialogOpen(false, targetIsInLinkDialog);
    };

    scope.addEventListener('keydown', handleKeyDown);
    return () => scope.removeEventListener('keydown', handleKeyDown);
  }, [disabled, linkDialogEscapeScopeRef, linkDialogOpen, locked, updateLinkDialogOpen]);

  function applyLink() {
    if (disabled || locked) return;
    const normalizedHref = href.trim();
    if (!isSafeRichTextHref(normalizedHref)) {
      setLinkError('Enter an absolute http, https, or mailto URL.');
      return;
    }
    editor
      .chain()
      .focus()
      .setLink({ href: normalizedHref, target: '_blank', rel: 'noopener noreferrer nofollow' })
      .run();
    updateLinkDialogOpen(false, true);
  }

  function removeLink() {
    if (disabled || locked) return;
    editor.chain().focus().unsetLink().run();
    updateLinkDialogOpen(false, true);
  }

  function cancelLink() {
    if (disabled || locked) return;
    updateLinkDialogOpen(false, true);
  }

  function toolbarButton(
    label: string,
    icon: ReactNode,
    action: () => void,
    active = false,
    unavailable = false
  ) {
    return (
      <Button
        key={label}
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        aria-pressed={active}
        title={label}
        disabled={disabled || unavailable}
        aria-disabled={locked || undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (disabled || locked || unavailable) return;
          action();
        }}
      >
        {icon}
      </Button>
    );
  }

  return (
    <div className="rich-text-toolbar" role="toolbar" aria-label={`${ariaLabel} formatting`}>
      {toolbarButton(
        'Bold',
        <Bold />,
        () => editor.chain().focus().toggleBold().run(),
        toolbarState.bold
      )}
      {toolbarButton(
        'Italic',
        <Italic />,
        () => editor.chain().focus().toggleItalic().run(),
        toolbarState.italic
      )}
      {toolbarButton(
        'Heading 1',
        <Heading1 />,
        () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
        toolbarState.heading1
      )}
      {toolbarButton(
        'Heading 2',
        <Heading2 />,
        () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
        toolbarState.heading2
      )}
      {toolbarButton(
        'Heading 3',
        <Heading3 />,
        () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
        toolbarState.heading3
      )}
      {toolbarButton(
        'Bullet list',
        <List />,
        () => editor.chain().focus().toggleBulletList().run(),
        toolbarState.bulletList
      )}
      {toolbarButton(
        'Numbered list',
        <ListOrdered />,
        () => editor.chain().focus().toggleOrderedList().run(),
        toolbarState.orderedList
      )}
      {toolbarButton('Link', <LinkIcon />, openLinkDialog, linkActive)}
      {onChooseImage && toolbarButton('Insert image', <ImagePlus />, onChooseImage)}
      {toolbarButton(
        'Code block',
        <Code />,
        () => editor.chain().focus().toggleCodeBlock().run(),
        toolbarState.codeBlock
      )}
      {toolbarButton(
        'Blockquote',
        <Quote />,
        () => editor.chain().focus().toggleBlockquote().run(),
        toolbarState.blockquote
      )}
      {toolbarButton('Horizontal rule', <Minus />, () =>
        editor.chain().focus().setHorizontalRule().run()
      )}
      {toolbarButton('Insert table', <Table2 />, () =>
        editor.chain().focus().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run()
      )}
      {toolbarButton(
        'Add table row',
        <Plus />,
        () => editor.chain().focus().addRowAfter().run(),
        false,
        !toolbarState.table
      )}
      {toolbarButton(
        'Add table column',
        <Plus />,
        () => editor.chain().focus().addColumnAfter().run(),
        false,
        !toolbarState.table
      )}
      {toolbarButton(
        'Delete table row',
        <Trash2 />,
        () => editor.chain().focus().deleteRow().run(),
        false,
        !toolbarState.table
      )}
      {toolbarButton(
        'Delete table column',
        <Trash2 />,
        () => editor.chain().focus().deleteColumn().run(),
        false,
        !toolbarState.table
      )}
      {toolbarButton(
        'Delete table',
        <Unlink />,
        () => editor.chain().focus().deleteTable().run(),
        false,
        !toolbarState.table
      )}
      {toolbarEnd && <span className="ml-auto flex shrink-0 items-center">{toolbarEnd}</span>}
      {linkDialogOpen && (
        <dialog open className="rich-text-link-dialog" aria-label="Edit link">
          <label htmlFor="rich-text-link-url" className="text-xs font-medium text-foreground">
            Link URL
          </label>
          <Input
            ref={linkInputRef}
            id="rich-text-link-url"
            type="text"
            value={href}
            readOnly={locked}
            aria-disabled={locked || undefined}
            aria-invalid={linkError !== null}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                applyLink();
              }
            }}
            onChange={(event) => {
              if (disabled || locked) return;
              setHref(event.currentTarget.value);
              setLinkError(null);
            }}
          />
          {linkError && (
            <p role="alert" className="text-xs text-destructive">
              {linkError}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={disabled}
              aria-disabled={locked || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onMouseDown={(event) => event.preventDefault()}
              onClick={applyLink}
            >
              Apply link
            </Button>
            {linkActive && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                aria-disabled={locked || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onMouseDown={(event) => event.preventDefault()}
                onClick={removeLink}
              >
                Remove link
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              aria-disabled={locked || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              onMouseDown={(event) => event.preventDefault()}
              onClick={cancelLink}
            >
              Cancel link
            </Button>
          </div>
        </dialog>
      )}
    </div>
  );
}

import { useMemo } from "react";
import ClampedSection from "@/components/ClampedSection";
import { MemoEditor } from "@/components/MemoEditor/MemoEditor";
import { AttachmentGallery, MemoMetadataRows } from "@/components/MemoMetadata";
import { separateAttachments } from "@/components/MemoMetadata/Attachment/attachmentHelpers";
import { isReferenceRelation } from "@/components/MemoMetadata/Relation/relationHelpers";
import { filterInlineManagedAttachments } from "@/utils/managed-attachment";
import { isCreatorOrInstanceAdmin } from "@/utils/user";
import { MemoReactionListView } from "../../MemoReactionListView";
import { useMemoHandlers } from "../hooks";
import { useMemoViewContext } from "../MemoViewContext";
import type { MemoBodyProps } from "../types";
import { CreatorDisplay } from "./MemoHeader";
import SpoilerOverlay from "./SpoilerOverlay";
import "./MemoBody.css";

const MemoBody: React.FC<MemoBodyProps> = ({ compact, showCreator }) => {
  const {
    memo,
    creator,
    currentUser,
    parentPage,
    blur,
    readonly,
    isArchived,
    isEditing,
    openEditor,
    closeEditor,
    onEditorFocusModeChange,
    openPreview,
  } = useMemoViewContext();

  // An archived memo is read-only until it is restored, even for its creator or an instance admin.
  const bodyReadonly = readonly || isArchived;

  const { handleMemoContentClick, handleMemoContentDoubleClick } = useMemoHandlers({
    readonly: bodyReadonly,
    openEditor,
    openPreview,
  });

  const referencedMemos = memo.relations.filter(isReferenceRelation);
  const hasText = memo.content.trim() !== "";
  // Memoized so AttachmentListView's own useMemo chain keeps its cache across body renders.
  const attachmentOnlyItems = useMemo(
    () => filterInlineManagedAttachments(memo.content, memo.attachments),
    [memo.content, memo.attachments],
  );
  const { visual, audio, docs } = useMemo(() => separateAttachments(attachmentOnlyItems), [attachmentOnlyItems]);

  // Editing takes the body's place inside the card's own frame: the session brings its
  // attachments, metadata and toolbar, so the read-only rows and reactions step aside.
  // Its timestamp row stands in for the header, leading with the creator when the
  // header would have shown one.
  if (isEditing) {
    return (
      <div data-slot="memo-body" className="w-full">
        <MemoEditor
          mode="edit"
          name={memo.name}
          frameless
          timestampLead={showCreator && creator ? <CreatorDisplay creator={creator} /> : undefined}
          autoFocus
          onConfirm={closeEditor}
          onCancel={closeEditor}
          onFocusModeChange={onEditorFocusModeChange}
        />
      </div>
    );
  }

  return (
    <div className="w-full flex flex-col justify-start items-start gap-2">
      <div data-slot="memo-body" inert={blur.hidden} className="w-full flex flex-col justify-start items-start gap-2">
        {/* Compact bounds the whole body — attachments included — behind one Show more.
              Reactions stay outside so they never hide under the fade. */}
        <ClampedSection enabled={Boolean(compact)}>
          {/* A memo of attachments alone has no text: an empty editor would still take a line and a gap. */}
          {hasText && (
            <MemoEditor
              name={memo.name}
              parentPage={parentPage}
              compact={Boolean(compact)}
              onClick={handleMemoContentClick}
              onDoubleClick={handleMemoContentDoubleClick}
            />
          )}
          <AttachmentGallery
            visual={visual}
            onImagePreview={openPreview}
            drawings={{ memo, canEdit: !bodyReadonly && isCreatorOrInstanceAdmin(memo, currentUser) }}
          />
          <MemoMetadataRows
            audio={audio}
            docs={docs}
            relations={referencedMemos}
            currentMemoName={memo.name}
            parentPage={parentPage}
            location={memo.location}
          />
          {blur.hidden && <SpoilerOverlay />}
        </ClampedSection>
      </div>

      <MemoReactionListView memo={memo} reactions={memo.reactions} />
    </div>
  );
};

export default MemoBody;

import { Button, Checkbox, Dialog, Field, Input } from "@usememos/ui";
import { PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { formatPoll, POLL_MAX_OPTIONS, POLL_MIN_OPTIONS } from "@/lib/poll";
import { useTranslate } from "@/utils/i18n";

interface CreatePollDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Receives the poll block's Markdown, to insert at the caret. */
  onCreate: (markdown: string) => void;
}

const emptyOptions = () => ["", ""];

/** Writes a poll block into the draft. Votes start once the memo is saved. */
const CreatePollDialog = ({ open, onOpenChange, onCreate }: CreatePollDialogProps) => {
  const t = useTranslate();
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(emptyOptions);
  const [multiple, setMultiple] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const filled = options.map((option) => option.trim()).filter(Boolean);
  const duplicate = new Set(filled.map((option) => option.toLowerCase())).size !== filled.length;
  const questionMissing = !question.trim();
  const tooFew = filled.length < POLL_MIN_OPTIONS;
  const invalid = questionMissing || tooFew || duplicate;

  const reset = () => {
    setQuestion("");
    setOptions(emptyOptions());
    setMultiple(false);
    setSubmitted(false);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (invalid) return;
    onCreate(`${formatPoll({ id: uuidv4(), question, type: multiple ? "multiple" : "single", options: filled })}\n`);
    handleOpenChange(false);
  };

  const optionsError = tooFew ? t("poll.create.options-too-few") : duplicate ? t("poll.create.options-duplicate") : undefined;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Popup closeLabel={t("common.close")}>
        <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
          <Dialog.Title>{t("poll.create.title")}</Dialog.Title>
          <Dialog.Description>{t("poll.create.description")}</Dialog.Description>
          <Field.Root invalid={submitted && questionMissing}>
            <Field.Label>{t("poll.create.question")}</Field.Label>
            <Input value={question} onChange={(event) => setQuestion(event.target.value)} autoComplete="off" autoFocus />
            {submitted && questionMissing && <Field.Error match>{t("poll.create.question-required")}</Field.Error>}
          </Field.Root>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 mu-label">{t("poll.create.options")}</legend>
            {options.map((option, index) => (
              // Options have no identity beyond their place in the list; the inputs are controlled.
              <div key={index} className="flex items-center gap-2">
                <Input
                  aria-label={t("poll.create.option-label", { number: index + 1 })}
                  value={option}
                  onChange={(event) => setOptions((previous) => previous.map((value, i) => (i === index ? event.target.value : value)))}
                  autoComplete="off"
                />
                <Button
                  variant="ghost"
                  aria-label={t("poll.create.remove-option")}
                  icon={<XIcon />}
                  disabled={options.length <= POLL_MIN_OPTIONS}
                  onClick={() => setOptions((previous) => previous.filter((_, i) => i !== index))}
                />
              </div>
            ))}
            {submitted && optionsError && (
              <p role="alert" className="mu-caption text-mu-danger">
                {optionsError}
              </p>
            )}
            <div>
              <Button
                variant="ghost"
                icon={<PlusIcon />}
                disabled={options.length >= POLL_MAX_OPTIONS}
                onClick={() => setOptions((previous) => [...previous, ""])}
              >
                {t("poll.create.add-option")}
              </Button>
            </div>
          </fieldset>
          <Field.Root>
            <Field.Label>
              <Checkbox checked={multiple} onCheckedChange={setMultiple} /> {t("poll.create.allow-multiple")}
            </Field.Label>
          </Field.Root>
          <Dialog.Footer>
            <Button type="button" variant="ghost" onClick={() => handleOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" type="submit">
              {t("poll.create.insert")}
            </Button>
          </Dialog.Footer>
        </form>
      </Dialog.Popup>
    </Dialog.Root>
  );
};

export default CreatePollDialog;

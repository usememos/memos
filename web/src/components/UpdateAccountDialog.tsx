import { Code } from "@connectrpc/connect";
import { Button, Dialog, Field, Input, Textarea, Tooltip } from "@usememos/ui";
import { isEqual } from "lodash-es";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useInstance } from "@/contexts/InstanceContext";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import { useUpdateUser } from "@/hooks/useUserQueries";
import { convertFileToBase64 } from "@/lib/browser";
import { handleError, hasConnectCode } from "@/lib/error";
import { showErrorToast, toast } from "@/lib/toast";
import { useTranslate } from "@/utils/i18n";
import { isValidUsername, MAX_USERNAME_LENGTH } from "@/utils/username";
import UserAvatar from "./UserAvatar";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}

interface State {
  avatarUrl: string;
  username: string;
  displayName: string;
  email: string;
  description: string;
}

function UpdateAccountDialog({ open, onOpenChange, onSuccess }: Props) {
  const t = useTranslate();
  const fieldErrors = useFieldErrors<"avatar" | "username">();
  const currentUser = useCurrentUser();
  const { setCurrentUser } = useAuth();
  const { generalSetting: instanceGeneralSetting } = useInstance();
  const { mutateAsync: updateUser } = useUpdateUser();
  const [state, setState] = useState<State>({
    avatarUrl: currentUser?.avatarUrl ?? "",
    username: currentUser?.username ?? "",
    displayName: currentUser?.displayName ?? "",
    email: currentUser?.email ?? "",
    description: currentUser?.description ?? "",
  });
  const [emailError, setEmailError] = useState<string | undefined>();
  // Changes whenever the dialog opens or closes, so an avatar read that finishes later is dropped.
  const openingRef = useRef(0);
  // The username in the field now, so a refusal that arrives after an edit is not shown for the new one.
  const usernameRef = useRef(state.username);

  // The dialog stays mounted while closed, so each opening starts again from the saved account;
  // otherwise a cancelled edit is saved with the next change.
  useEffect(() => {
    openingRef.current += 1;
    if (!open) return;
    fieldErrors.clear("avatar");
    fieldErrors.clear("username");
    usernameRef.current = currentUser?.username ?? "";
    setState({
      avatarUrl: currentUser?.avatarUrl ?? "",
      username: currentUser?.username ?? "",
      displayName: currentUser?.displayName ?? "",
      email: currentUser?.email ?? "",
      description: currentUser?.description ?? "",
    });
    setEmailError(undefined);
  }, [open]);

  const handleCloseBtnClick = () => {
    onOpenChange(false);
  };

  const setPartialState = (partialState: Partial<State>) => {
    setState((state) => {
      return {
        ...state,
        ...partialState,
      };
    });
  };

  const handleAvatarChanged = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const image = files[0];
      // A browser reports no change while the input already holds the chosen file. Cleared, so
      // the same image can be chosen again after it was removed or the dialog was cancelled.
      e.target.value = "";
      if (image.size > 2 * 1024 * 1024) {
        fieldErrors.set("avatar", t("setting.account.avatar-too-large"));
        return;
      }
      const opening = openingRef.current;
      try {
        const base64 = await convertFileToBase64(image);
        if (opening !== openingRef.current) return;
        fieldErrors.clear("avatar");
        setPartialState({
          avatarUrl: base64,
        });
      } catch (error) {
        console.error(error);
        if (opening !== openingRef.current) return;
        fieldErrors.set("avatar", t("setting.account.avatar-unreadable"));
      }
    }
  };

  const handleDisplayNameChanged = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPartialState({
      displayName: e.target.value as string,
    });
  };

  const handleUsernameChanged = (e: React.ChangeEvent<HTMLInputElement>) => {
    usernameRef.current = e.target.value;
    fieldErrors.clear("username");
    setPartialState({
      username: e.target.value as string,
    });
  };

  const handleEmailChanged = (e: React.ChangeEvent<HTMLInputElement>) => {
    setEmailError(undefined);
    setState((state) => {
      return {
        ...state,
        email: e.target.value as string,
      };
    });
  };

  const handleDescriptionChanged = (e: { target: { value: string } }) => {
    setState((state) => {
      return {
        ...state,
        description: e.target.value as string,
      };
    });
  };

  const handleSaveBtnClick = async () => {
    if (state.username === "") {
      fieldErrors.set("username", t("message.fill-all"));
      return;
    }
    // A username saved before the format rule stays valid until it is changed.
    if (state.username !== currentUser?.username && !isValidUsername(state.username)) {
      fieldErrors.set("username", t("auth.username-invalid", { max: MAX_USERNAME_LENGTH }));
      return;
    }

    fieldErrors.clear("username");
    setEmailError(undefined);
    try {
      const updateMask = [];
      if (!isEqual(currentUser?.username, state.username)) {
        updateMask.push("username");
      }
      if (!isEqual(currentUser?.displayName, state.displayName)) {
        updateMask.push("display_name");
      }
      if (!isEqual(currentUser?.email, state.email)) {
        updateMask.push("email");
      }
      if (!isEqual(currentUser?.avatarUrl, state.avatarUrl)) {
        updateMask.push("avatar_url");
      }
      if (!isEqual(currentUser?.description, state.description)) {
        updateMask.push("description");
      }
      // The server refuses an update without fields, so there is nothing to send.
      if (updateMask.length === 0) {
        onOpenChange(false);
        return;
      }
      const updatedUser = await updateUser({
        user: {
          name: currentUser?.name,
          username: state.username,
          displayName: state.displayName,
          email: state.email,
          avatarUrl: state.avatarUrl,
          description: state.description,
        },
        updateMask,
      });
      setCurrentUser(updatedUser);
      toast.add({ title: t("message.update-succeed"), type: "success" });
      onSuccess?.();
      onOpenChange(false);
    } catch (error: unknown) {
      // The username and the email are the only values that can already be in use.
      if (hasConnectCode(error, Code.AlreadyExists)) {
        if (error.rawMessage.includes("email")) {
          setEmailError(t("setting.account.email-in-use"));
        } else if (usernameRef.current === state.username) {
          fieldErrors.set("username", t("auth.username-taken"));
        }
        return;
      }
      await handleError(error, showErrorToast, {
        context: "Update account",
      });
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Popup closeLabel={t("common.close")}>
        <Dialog.Title>{t("setting.account.update-information")}</Dialog.Title>
        <div className="flex flex-col gap-4">
          <Field.Root invalid={!!fieldErrors.errors.avatar}>
            <div className="flex flex-row items-center gap-2">
              <span className="mu-label">{t("common.avatar")}</span>
              <label className="relative cursor-pointer rounded-full hover:opacity-80 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-mu-focus">
                <UserAvatar className="w-10 h-10" avatarUrl={state.avatarUrl} name={state.displayName || currentUser?.username} />
                {/* Hidden from sight only: an invisible input cannot take keyboard focus. */}
                <input
                  type="file"
                  accept="image/*"
                  aria-label={t("common.avatar")}
                  className="mu-visually-hidden"
                  onChange={handleAvatarChanged}
                />
              </label>
              {state.avatarUrl && (
                <Tooltip.Root>
                  <Tooltip.Trigger
                    render={
                      <Button
                        variant="ghost"
                        size="xs"
                        aria-label={t("common.clear")}
                        icon={<XIcon />}
                        onClick={() => setPartialState({ avatarUrl: "" })}
                      />
                    }
                  />
                  <Tooltip.Popup>{t("common.clear")}</Tooltip.Popup>
                </Tooltip.Root>
              )}
            </div>
            {fieldErrors.errors.avatar && <Field.Error match>{fieldErrors.errors.avatar}</Field.Error>}
          </Field.Root>
          <Field.Root invalid={!!fieldErrors.errors.username}>
            <Field.Label>
              {t("common.username")}
              <span className="mu-body text-mu-text-secondary ml-1">({t("setting.account.username-note")})</span>
            </Field.Label>
            <Input
              id="username"
              value={state.username}
              onChange={handleUsernameChanged}
              disabled={instanceGeneralSetting.disallowChangeUsername}
            />
            {fieldErrors.errors.username && (
              <Field.Error match role="alert">
                {fieldErrors.errors.username}
              </Field.Error>
            )}
          </Field.Root>
          <Field.Root>
            <Field.Label>
              {t("common.nickname")}
              <span className="mu-body text-mu-text-secondary ml-1">({t("setting.account.nickname-note")})</span>
            </Field.Label>
            <Input
              id="displayName"
              value={state.displayName}
              onChange={handleDisplayNameChanged}
              disabled={instanceGeneralSetting.disallowChangeNickname}
            />
          </Field.Root>
          <Field.Root invalid={!!emailError}>
            <Field.Label>
              {t("common.email")}
              <span className="mu-body text-mu-text-secondary ml-1">({t("setting.account.email-note")})</span>
            </Field.Label>
            <Input id="email" type="email" value={state.email} onChange={handleEmailChanged} />
            {emailError && <Field.Error match>{emailError}</Field.Error>}
          </Field.Root>
          <Field.Root>
            <Field.Label>{t("common.description")}</Field.Label>
            <Textarea id="description" rows={2} value={state.description} onChange={handleDescriptionChanged} />
          </Field.Root>
        </div>
        <Dialog.Footer>
          <Button variant="ghost" onClick={handleCloseBtnClick}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" onClick={handleSaveBtnClick}>
            {t("common.save")}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
}

export default UpdateAccountDialog;

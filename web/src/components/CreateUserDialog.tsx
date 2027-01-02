import { create } from "@bufbuild/protobuf";
import { FieldMaskSchema } from "@bufbuild/protobuf/wkt";
import { Code } from "@connectrpc/connect";
import { Button, Dialog, Field, Input, Select } from "@usememos/ui";
import { useEffect, useRef, useState } from "react";
import { userServiceClient } from "@/connect";
import { useInstance } from "@/contexts/InstanceContext";
import { isFieldManaged, useManagedResource } from "@/hooks/useConfigurationQueries";
import { useFieldErrors } from "@/hooks/useFieldErrors";
import useLoading from "@/hooks/useLoading";
import { handleError, hasConnectCode } from "@/lib/error";
import { showErrorToast, toast } from "@/lib/toast";
import { User, User_Role, UserSchema } from "@/types/proto/api/user_service_pb";
import { useTranslate } from "@/utils/i18n";
import { isValidUsername, MAX_USERNAME_LENGTH } from "@/utils/username";
import ManagedByConfigurationChip from "./Settings/ManagedByConfigurationChip";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user?: User;
  onSuccess?: () => void;
}

function CreateUserDialog({ open, onOpenChange, user: initialUser, onSuccess }: Props) {
  const t = useTranslate();
  const passwordAuthAllowed = !useInstance().generalSetting.disallowPasswordAuth;
  const fieldErrors = useFieldErrors<"username" | "password">();
  const [user, setUser] = useState(
    create(
      UserSchema,
      initialUser ? { name: initialUser.name, username: initialUser.username, role: initialUser.role } : { role: User_Role.USER },
    ),
  );
  // The username in the field now, so a refusal that arrives after an edit is not shown for the new one.
  const usernameRef = useRef(user.username);
  const requestState = useLoading(false);
  const isCreating = !initialUser;
  // The password is write-only, so configuration never locks it.
  const managed = useManagedResource(initialUser?.name ?? "");
  const roleOptions = [
    { value: User_Role.USER, label: t("setting.member.user") },
    { value: User_Role.ADMIN, label: t("setting.member.admin") },
  ];

  // The dialog stays mounted while closed, so each opening starts again from the saved user;
  // otherwise a cancelled edit, such as a typed password, is sent with the next change.
  useEffect(() => {
    if (!open) return;
    fieldErrors.clear("username");
    fieldErrors.clear("password");
    usernameRef.current = initialUser?.username ?? "";
    if (initialUser) {
      setUser(create(UserSchema, { name: initialUser.name, username: initialUser.username, role: initialUser.role }));
    } else {
      setUser(create(UserSchema, { role: User_Role.USER }));
    }
  }, [open, initialUser]);

  const setPartialUser = (state: Partial<User>) => {
    setUser({
      ...user,
      ...state,
    });
  };

  const handleConfirm = async () => {
    if (isCreating && (!user.username || !user.password)) {
      fieldErrors.set(!user.username ? "username" : "password", t("setting.member.username-password-required"));
      return;
    }
    // A username saved before the format rule stays valid until it is changed.
    if (user.username !== initialUser?.username && !isValidUsername(user.username)) {
      fieldErrors.set("username", t("auth.username-invalid", { max: MAX_USERNAME_LENGTH }));
      return;
    }

    try {
      requestState.setLoading();
      fieldErrors.clear("username");
      if (isCreating) {
        await userServiceClient.createUser({ user });
        toast.add({ title: t("setting.member.create-success"), type: "success" });
      } else {
        const password = passwordAuthAllowed ? user.password : "";
        const updateMask = [];
        if (user.username !== initialUser.username) {
          updateMask.push("username");
        }
        if (password) {
          updateMask.push("password");
        }
        if (user.role !== initialUser.role) {
          updateMask.push("role");
        }
        // The server refuses an update without fields, so there is nothing to send.
        if (updateMask.length === 0) {
          requestState.setFinish();
          onOpenChange(false);
          return;
        }
        const userToUpdate = create(UserSchema, { ...user, password });
        await userServiceClient.updateUser({ user: userToUpdate, updateMask: create(FieldMaskSchema, { paths: updateMask }) });
        toast.add({ title: t("setting.member.update-success"), type: "success" });
      }
      requestState.setFinish();
      onSuccess?.();
      onOpenChange(false);
    } catch (error: unknown) {
      // This dialog sends no email, so the username is the only value that can already be in use.
      if (hasConnectCode(error, Code.AlreadyExists)) {
        requestState.setError();
        if (usernameRef.current === user.username) fieldErrors.set("username", t("auth.username-taken"));
        return;
      }
      handleError(error, showErrorToast, {
        context: isCreating ? "Create user" : "Update user",
        onError: () => requestState.setError(),
      });
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Popup closeLabel={t("common.close")}>
        <Dialog.Title>{isCreating ? t("setting.member.create-user") : t("setting.member.edit-user")}</Dialog.Title>
        {managed ? (
          <div className="flex">
            <ManagedByConfigurationChip resource={managed} />
          </div>
        ) : null}
        <div className="flex flex-col gap-4">
          <Field.Root invalid={!!fieldErrors.errors.username}>
            <Field.Label>{t("common.username")}</Field.Label>
            <Input
              id="username"
              type="text"
              placeholder={t("common.username")}
              disabled={isFieldManaged(managed, "username")}
              value={user.username}
              onChange={(e) => {
                usernameRef.current = e.target.value;
                fieldErrors.clear("username");
                setPartialUser({
                  username: e.target.value,
                });
              }}
            />
            {fieldErrors.errors.username && (
              <Field.Error match role="alert">
                {fieldErrors.errors.username}
              </Field.Error>
            )}
          </Field.Root>
          {passwordAuthAllowed && (
            <Field.Root invalid={!!fieldErrors.errors.password}>
              <Field.Label>{t("common.password")}</Field.Label>
              <Input
                id="password"
                type="password"
                placeholder={t("common.password")}
                autoComplete="off"
                value={user.password}
                onChange={(e) => (
                  fieldErrors.clear("password"),
                  setPartialUser({
                    password: e.target.value,
                  })
                )}
              />
              {fieldErrors.errors.password && <Field.Error match>{fieldErrors.errors.password}</Field.Error>}
            </Field.Root>
          )}
          <Field.Root>
            <Field.Label>{t("common.role")}</Field.Label>
            <Select.Root
              items={roleOptions}
              disabled={isFieldManaged(managed, "role")}
              value={user.role}
              onValueChange={(role) => role !== null && setPartialUser({ role })}
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Popup>
                {roleOptions.map((option) => (
                  <Select.Item key={option.value} value={option.value}>
                    {option.label}
                  </Select.Item>
                ))}
              </Select.Popup>
            </Select.Root>
          </Field.Root>
        </div>
        <Dialog.Footer>
          <Button variant="ghost" disabled={requestState.isLoading} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={requestState.isLoading} onClick={handleConfirm}>
            {t("common.confirm")}
          </Button>
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
}

export default CreateUserDialog;

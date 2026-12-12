import { describe, expect, it } from "vitest";
import { User, User_Role } from "@/types/proto/api/user_service_pb";
import { isCreatorOrInstanceAdmin } from "@/utils/user";

const user = (name: string, role: User_Role) => ({ name, role }) as User;

describe("isCreatorOrInstanceAdmin", () => {
  const memo = { creator: "users/alice" };

  it("allows the creator", () => {
    expect(isCreatorOrInstanceAdmin(memo, user("users/alice", User_Role.USER))).toBe(true);
  });

  it("allows an instance admin as superuser", () => {
    expect(isCreatorOrInstanceAdmin(memo, user("users/root", User_Role.ADMIN))).toBe(true);
  });

  it("denies other users and anonymous viewers", () => {
    expect(isCreatorOrInstanceAdmin(memo, user("users/bob", User_Role.USER))).toBe(false);
    expect(isCreatorOrInstanceAdmin(memo, undefined)).toBe(false);
  });
});

import { and, eq, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "../../packages/auth/auth";
import { adminPublisher } from "../../packages/auth/staff";
import { developers, operators, staffRoles } from "../../packages/db/platform";
import { user } from "../../packages/db/schema";

// 与 developerPublisher 一致。用当前角色计算资格，不把管理员身份写成永久获批的申请。
export const effectiveDevelopers = db
  .select({
    userId: user.id,
    publisher: sql<string>`coalesce(${developers.publisher}, ${adminPublisher})`.as("publisher"),
  })
  .from(user)
  .leftJoin(developers, and(eq(developers.userId, user.id), eq(developers.status, "approved")))
  .leftJoin(operators, eq(operators.userId, user.id))
  .leftJoin(staffRoles, eq(staffRoles.userId, user.id))
  .where(
    or(isNotNull(operators.userId), and(isNotNull(developers.userId), isNull(staffRoles.userId))),
  )
  .as("effective_developer");

// 已成为管理员的账号暂不处理历史申请。撤销角色后恢复原有状态。
export const ordinaryApplicant = notInArray(
  developers.userId,
  db.select({ id: operators.userId }).from(operators),
);

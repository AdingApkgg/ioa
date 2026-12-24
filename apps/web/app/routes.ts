import { index, type RouteConfig, route } from "@react-router/dev/routes";
export default [
  route("developer/playground", "./playground.tsx"),
  route("status", "./status.tsx"),
  index("./home.tsx"),
  route("device", "./device.tsx"),
  route("mfa", "./mfa.tsx"),
  route("recover", "./recover.tsx"),
  route("login", "./login.tsx"),
  route("register", "./register.tsx"),
  route("developer/debug", "./debug.tsx"),
  route("developer/usage", "./usage.tsx"),
  route(":section", "./workspace.tsx"),
  route("docs", "./docs.tsx"),
  route("info/:topic", "./info.tsx"),
  route("consent", "./consent.tsx"),
] satisfies RouteConfig;

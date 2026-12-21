import { redirect } from "next/navigation";

// Settings moved: your own account is under /account, users under /users.
export default function SettingsPage() {
  redirect("/account");
}

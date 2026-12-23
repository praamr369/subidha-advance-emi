"use client";

import NotificationCenterPanel from "@/components/notifications/NotificationCenterPanel";
import { ROUTES } from "@/lib/routes";
import { archiveNotification, listStaffNotifications, markNotificationRead } from "@/services/notifications";

export default function StaffNotificationsPage() {
  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <h1 className="text-xl font-bold text-foreground sm:text-2xl">Notifications</h1>
        <p className="text-sm text-muted-foreground">
          Your task, salary, advance, leave, and workshop alerts.
        </p>
      </header>
      <NotificationCenterPanel
        role="staff"
        title="Staff Notifications"
        subtitle="Your task, salary, advance, leave, and workshop alerts."
        breadcrumbs={[
          { label: "Staff", href: ROUTES.staff.dashboard },
          { label: "Notifications" },
        ]}
        list={listStaffNotifications}
        markRead={markNotificationRead}
        archive={archiveNotification}
        showHeader={false}
      />
    </div>
  );
}

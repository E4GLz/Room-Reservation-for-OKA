"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { StatePanel } from "@/components/ui/state-panel";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/components/providers/language-provider";
import { useSession } from "@/components/providers/session-provider";
import { extractFlattenedFormError, readErrorMessage } from "@/lib/client-errors";
import { WEEKDAY_OPTIONS } from "@/lib/constants";
import type { AppSettingsRecord, SettingsFormValues } from "@/lib/types";

type EmailTestResult = { ok: boolean; message: string; hint?: string | null };

function mapInitialValues(settings: AppSettingsRecord): SettingsFormValues {
  return {
    siteTitle: settings.siteTitle,
    siteTitleArabic: "siteTitleArabic" in settings ? settings.siteTitleArabic ?? "" : "",
    siteDescription: settings.siteDescription,
    workWeekStart: settings.workWeekStart,
    workWeekEnd: settings.workWeekEnd,
    upcomingReminderHours: settings.upcomingReminderHours,
    blockedDays: settings.blockedDays.map((day) => ({
      id: day.id,
      date: String(day.date).slice(0, 10),
      label: day.label,
      notes: day.notes ?? ""
    }))
  };
}

export function SettingsPage({ settings }: { settings: AppSettingsRecord }) {
  const { t } = useLanguage();
  const { user } = useSession();
  const [form, setForm] = useState<SettingsFormValues>(() => mapInitialValues(settings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [testingEmail, setTestingEmail] = useState(false);
  const [emailResult, setEmailResult] = useState<EmailTestResult | null>(null);

  // This has to run before the admin check below returns early. A hook that is
  // skipped on some renders breaks the Rules of Hooks and throws as soon as the
  // role changes without a full reload.
  useEffect(() => {
    setForm(mapInitialValues(settings));
    setError("");
    setSaving(false);
  }, [settings]);

  const reminderOptions = [
    { value: 1, label: "1 hour before" },
    { value: 2, label: "2 hours before" },
    { value: 4, label: "4 hours before" },
    { value: 8, label: "8 hours before" },
    { value: 24, label: "1 day before" },
    { value: 48, label: "2 days before" }
  ];

  if (user?.role !== "ADMIN") {
    return <StatePanel title={t("Admin access required")} message={t("Only admin users can update booking settings.")} />;
  }

  async function handleTestEmail() {
    setTestingEmail(true);
    setEmailResult(null);

    try {
      const response = await fetch("/api/notifications/test-email", { method: "POST" });
      const payload = await response.json().catch(() => null);

      if (response.ok && payload?.ok) {
        setEmailResult({
          ok: true,
          message: `${t("Test email sent to")} ${payload.recipient}. ${t("Check the inbox, and the spam folder if it does not appear.")}`
        });
      } else {
        setEmailResult({
          ok: false,
          message: payload?.error ?? payload?.message ?? t("The test email could not be sent."),
          hint: payload?.hint ?? null
        });
      }
    } catch (testError) {
      setEmailResult({
        ok: false,
        message: testError instanceof Error ? testError.message : t("The test email could not be sent."),
        hint: null
      });
    } finally {
      setTestingEmail(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");

    try {
      const response = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form)
      });

      if (!response.ok) {
        setError(await readErrorMessage(response, t("Unable to save settings."), extractFlattenedFormError));
        setSaving(false);
        return;
      }

      window.location.reload();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : t("Unable to save settings."));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 px-8 py-6">
      <Card>
        <form className="space-y-6" onSubmit={handleSubmit}>
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <label className="mb-2 block text-sm font-medium text-slate-700">{t("Website title")}</label>
              <Input value={form.siteTitle} onChange={(event) => setForm({ ...form, siteTitle: event.target.value })} />
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-slate-700">{t("Website title in Arabic")}</label>
              <Input value={form.siteTitleArabic ?? ""} onChange={(event) => setForm({ ...form, siteTitleArabic: event.target.value })} />
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-slate-700">{t("Workweek start day")}</label>
              <Select
                value={String(form.workWeekStart)}
                onChange={(event) => setForm({ ...form, workWeekStart: Number(event.target.value) })}
              >
                {WEEKDAY_OPTIONS.map((day) => (
                  <option key={day.value} value={day.value}>
                    {t(day.label)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="lg:col-span-2">
              <label className="mb-2 block text-sm font-medium text-slate-700">{t("Website description")}</label>
              <Textarea value={form.siteDescription} onChange={(event) => setForm({ ...form, siteDescription: event.target.value })} />
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-slate-700">{t("Workweek end day")}</label>
              <Select
                value={String(form.workWeekEnd)}
                onChange={(event) => setForm({ ...form, workWeekEnd: Number(event.target.value) })}
              >
                {WEEKDAY_OPTIONS.map((day) => (
                  <option key={day.value} value={day.value}>
                    {t(day.label)}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <label className="mb-2 block text-sm font-medium text-slate-700">{t("Upcoming meeting reminder")}</label>
              <Select
                value={String(form.upcomingReminderHours)}
                onChange={(event) => setForm({ ...form, upcomingReminderHours: Number(event.target.value) })}
              >
                {reminderOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </Select>
              <p className="mt-2 text-xs text-slate-500">
                {t("Reminder emails are prepared for active admin accounts using this lead time.")}
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-slate-950">{t("Blocked booking days")}</h3>
                <p className="mt-1 text-sm text-slate-500">{t("Use this list for national day, Eid, shutdown periods, or any days that should not accept bookings.")}</p>
              </div>
              <Button
                type="button"
                variant="secondary"
                className="dark-mode-white-button"
                onClick={() =>
                  setForm((current) => ({
                    ...current,
                    blockedDays: [...current.blockedDays, { date: "", label: "", notes: "" }]
                  }))
                }
              >
                {t("Add blocked day")}
              </Button>
            </div>

            {form.blockedDays.length === 0 ? (
              <StatePanel title={t("No blocked days")} message={t("Bookings will be allowed on all dates until you add a blocked day.")} />
            ) : (
              form.blockedDays.map((blockedDay, index) => (
                <Card key={`${blockedDay.id ?? "new"}-${index}`} className="rounded-[22px] bg-slate-50">
                  <div className="grid gap-4 lg:grid-cols-[180px_1fr_1fr_auto]">
                    <Input
                      type="date"
                      value={blockedDay.date}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          blockedDays: current.blockedDays.map((entry, entryIndex) =>
                            entryIndex === index ? { ...entry, date: event.target.value } : entry
                          )
                        }))
                      }
                    />
                    <Input
                      placeholder={t("Day label")}
                      value={blockedDay.label}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          blockedDays: current.blockedDays.map((entry, entryIndex) =>
                            entryIndex === index ? { ...entry, label: event.target.value } : entry
                          )
                        }))
                      }
                    />
                    <Input
                      placeholder={t("Optional note")}
                      value={blockedDay.notes}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          blockedDays: current.blockedDays.map((entry, entryIndex) =>
                            entryIndex === index ? { ...entry, notes: event.target.value } : entry
                          )
                        }))
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        setForm((current) => ({
                          ...current,
                          blockedDays: current.blockedDays.filter((_, entryIndex) => entryIndex !== index)
                        }))
                      }
                    >
                      {t("Remove")}
                    </Button>
                  </div>
                </Card>
              ))
            )}
          </div>

          {error ? <div className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div> : null}

          <div className="flex justify-end">
            <Button type="submit" disabled={saving} className="dark-mode-white-button">
              {saving ? t("Saving...") : t("Save settings")}
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <div className="space-y-4">
          <div>
            <h3 className="text-lg font-semibold text-slate-950">{t("Email notifications")}</h3>
            <p className="mt-1 text-sm text-slate-500">
              {t(
                "Approval requests, room change notices, and meeting reminders are delivered by email. Send a test message to confirm the mail server is reachable."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="secondary"
              className="dark-mode-white-button"
              disabled={testingEmail}
              onClick={handleTestEmail}
            >
              {testingEmail ? t("Sending...") : t("Send test email")}
            </Button>
            <span className="text-xs text-slate-500">
              {t("The test message goes to your own address:")} {user.email}
            </span>
          </div>

          {emailResult ? (
            <div
              className={
                emailResult.ok
                  ? "rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
                  : "rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-700"
              }
            >
              <p>{emailResult.message}</p>
              {emailResult.hint ? <p className="mt-2 text-xs opacity-90">{emailResult.hint}</p> : null}
            </div>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

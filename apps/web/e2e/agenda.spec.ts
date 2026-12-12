import { expect, test, type Page } from "@playwright/test";
import { agendaPath, bookingsByProfessional, tenantId } from "./support";

const professionals = Object.keys(bookingsByProfessional) as Array<
  keyof typeof bookingsByProfessional
>;

// Each professional's timeline is a list named by its column heading.
const column = (page: Page, name: string) =>
  page.getByRole("list", { name, exact: true });
const filter = (page: Page) =>
  page.getByRole("navigation", { name: "Profesionales" });
const days = (page: Page) => page.getByRole("navigation", { name: "Día" });

async function openToday(page: Page) {
  await page.goto(agendaPath);
  await expect(page.getByRole("heading", { name: "Agenda" })).toBeVisible();
  await expect(days(page).getByRole("link", { name: "Hoy" })).toHaveAttribute(
    "aria-current",
    "date",
  );
}

test("today's agenda shows each professional's bookings and bands", async ({
  page,
}) => {
  await openToday(page);

  for (const name of professionals) {
    const list = column(page, name);
    await expect(list).toBeVisible();
    await expect(list.getByRole("article")).toHaveCount(
      bookingsByProfessional[name].length,
    );
    for (const customer of bookingsByProfessional[name])
      await expect(
        list.getByRole("heading", { level: 3, name: customer }),
      ).toBeAttached();
    // The tenant-wide extra opening crosses every column.
    await expect(list.getByText("Apertura extra")).toBeAttached();
  }
  await expect(column(page, "Lucas").getByText("Bloqueo")).toBeAttached();
  await expect(column(page, "Martín").getByText("Bloqueo")).toHaveCount(0);
  await expect(page.getByText("No hay turnos para este día.")).toHaveCount(0);
});

test("the professional filter narrows the timeline and can be cleared", async ({
  page,
}) => {
  await openToday(page);

  const martin = filter(page).getByRole("link", { name: "Martín" });
  await martin.click();
  await expect(page).toHaveURL(/[?&]resourceId=/);
  await expect(martin).toHaveAttribute("aria-current", "page");
  await expect(column(page, "Martín").getByRole("article")).toHaveCount(3);
  await expect(column(page, "Lucas")).toHaveCount(0);
  await expect(column(page, "Bruno")).toHaveCount(0);
  await expect(page.getByText("Tomás Gómez")).toHaveCount(0);

  const uppercase = new URL(page.url());
  const resourceId = uppercase.searchParams.get("resourceId")!;
  uppercase.searchParams.set("resourceId", resourceId.toUpperCase());
  await page.goto(uppercase.href);
  await expect(column(page, "Martín").getByRole("article")).toHaveCount(3);
  await expect(filter(page).getByRole("link", { name: "Martín" })).toHaveCount(
    1,
  );

  await filter(page).getByRole("link", { name: "Todos" }).click();
  await expect(page).not.toHaveURL(/resourceId=/);
  for (const name of professionals)
    await expect(column(page, name)).toBeVisible();
});

test("a day without bookings shows the empty state", async ({ page }) => {
  await openToday(page);

  // The mock moves the fixture's only day to today, so tomorrow is empty.
  await days(page).getByRole("link", { name: "Día siguiente" }).click();
  await expect(page).toHaveURL(/[?&]date=\d{4}-\d{2}-\d{2}/);
  await expect(page.getByText("No hay turnos para este día.")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  for (const name of professionals)
    await expect(column(page, name)).toBeVisible();
});

test("day, filter and section navigation keep the tenant", async ({ page }) => {
  await openToday(page);
  const inAgenda = new RegExp(`/crm/${tenantId}/agenda(\\?|$)`);

  await filter(page).getByRole("link", { name: "Lucas" }).click();
  await expect(page).toHaveURL(/resourceId=/);
  await days(page).getByRole("link", { name: "Día siguiente" }).click();
  await expect(page).toHaveURL(/date=.*resourceId=|resourceId=.*date=/);
  await expect(page).toHaveURL(inAgenda);
  await days(page).getByRole("link", { name: "Día anterior" }).click();
  await expect(column(page, "Lucas").getByRole("article")).toHaveCount(2);
  await expect(page).toHaveURL(inAgenda);
  await days(page).getByRole("link", { name: "Hoy" }).click();
  await expect(page).not.toHaveURL(/date=/);
  await expect(page).toHaveURL(inAgenda);

  const sections = page.getByRole("navigation", { name: "Secciones del CRM" });
  await sections.getByRole("link", { name: "Operación" }).click();
  await expect(page).toHaveURL(new RegExp(`/crm/${tenantId}$`));
  await sections.getByRole("link", { name: "Agenda" }).click();
  await expect(page).toHaveURL(inAgenda);
  await expect(column(page, "Martín")).toBeVisible();
});

test("on mobile the page does not scroll sideways and controls are tappable", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "Mobile layout only");
  await openToday(page);
  await expect(column(page, "Martín")).toBeVisible();

  // Measured again until the layout settles, with the same criteria.
  await expect(async () => {
    // The timeline scrolls inside its own region; the document must not.
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);

    const controls = page
      .getByRole("navigation", {
        name: /^(Día|Profesionales|Secciones del CRM)$/,
      })
      .getByRole("link");
    const small: string[] = [];
    for (const control of await controls.all()) {
      const box = await control.boundingBox();
      if (!box || box.width < 44 || box.height < 44)
        small.push(
          `${await control.innerText()}: ${box ? `${box.width}x${box.height}` : "hidden"}`,
        );
    }
    expect(await controls.count()).toBeGreaterThan(5);
    expect(small).toEqual([]);
  }).toPass({ timeout: 15_000 });
});

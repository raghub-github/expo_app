import { getSql } from "../client";

export type CelebrationAudience = "all" | "selected" | "individual";

export type CelebrationTarget = {
  id: number;
  systemUserId: string;
  fullName: string;
  email: string | null;
  mobile: string;
};

export type CelebrationBannerRow = {
  id: number;
  festivalName: string;
  message: string;
  audience: CelebrationAudience;
  bgColor: string;
  textColor: string;
  showCrackers: boolean;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  createdAt: string;
  targetCount: number;
  targets: CelebrationTarget[];
};

export type ActiveDashboardCelebration = {
  id: number;
  festivalName: string;
  message: string;
  bgColor: string;
  textColor: string;
  showCrackers: boolean;
  startsAt: string | null;
  endsAt: string | null;
};

function asAudience(value: string): CelebrationAudience {
  if (value === "selected" || value === "individual") return value;
  return "all";
}

export async function searchCelebrationSystemUsers(query: string): Promise<CelebrationTarget[]> {
  const sql = getSql();
  const q = query.trim();
  if (q.length < 1) return [];
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const rows = await sql<
    {
      id: number;
      system_user_id: string;
      full_name: string;
      email: string | null;
      mobile: string;
    }[]
  >`
    SELECT id, system_user_id, full_name, email, mobile
    FROM public.system_users
    WHERE deleted_at IS NULL
      AND (
        system_user_id ILIKE ${like}
        OR full_name ILIKE ${like}
        OR COALESCE(email, '') ILIKE ${like}
        OR mobile ILIKE ${like}
      )
    ORDER BY full_name ASC
    LIMIT 8
  `;
  return rows.map((row) => ({
    id: Number(row.id),
    systemUserId: row.system_user_id,
    fullName: row.full_name,
    email: row.email,
    mobile: row.mobile,
  }));
}

export async function listCelebrationBanners(): Promise<CelebrationBannerRow[]> {
  const sql = getSql();
  const banners = await sql<
    {
      id: number;
      festival_name: string;
      message: string;
      audience: string;
      bg_color: string;
      text_color: string;
      show_crackers: boolean;
      starts_at: Date | string | null;
      ends_at: Date | string | null;
      is_active: boolean;
      created_at: Date | string;
    }[]
  >`
    SELECT id, festival_name, message, audience, bg_color, text_color, show_crackers, starts_at, ends_at, is_active, created_at
    FROM public.celebration_banners
    ORDER BY created_at DESC
    LIMIT 50
  `;
  if (banners.length === 0) return [];

  const ids = banners.map((b) => Number(b.id));
  const targets = await sql<
    {
      banner_id: number;
      id: number;
      system_user_id: string;
      full_name: string;
      email: string | null;
      mobile: string;
    }[]
  >`
    SELECT t.banner_id, u.id, u.system_user_id, u.full_name, u.email, u.mobile
    FROM public.celebration_banner_targets t
    JOIN public.system_users u ON u.id = t.system_user_id
    WHERE t.banner_id IN ${sql(ids)}
    ORDER BY u.full_name ASC
  `;

  const byBanner = new Map<number, CelebrationTarget[]>();
  for (const row of targets) {
    const bannerId = Number(row.banner_id);
    const list = byBanner.get(bannerId) ?? [];
    list.push({
      id: Number(row.id),
      systemUserId: row.system_user_id,
      fullName: row.full_name,
      email: row.email,
      mobile: row.mobile,
    });
    byBanner.set(bannerId, list);
  }

  return banners.map((banner) => {
    const list = byBanner.get(Number(banner.id)) ?? [];
    return {
      id: Number(banner.id),
      festivalName: banner.festival_name,
      message: banner.message,
      audience: asAudience(banner.audience),
      bgColor: banner.bg_color || "#3ECF8E",
      textColor: banner.text_color || "#FFFFFF",
      showCrackers: Boolean(banner.show_crackers),
      startsAt: banner.starts_at ? new Date(banner.starts_at).toISOString() : null,
      endsAt: banner.ends_at ? new Date(banner.ends_at).toISOString() : null,
      isActive: Boolean(banner.is_active),
      createdAt: new Date(banner.created_at).toISOString(),
      targetCount: list.length,
      targets: list,
    };
  });
}

export async function createCelebrationBanner(input: {
  festivalName: string;
  message: string;
  audience: CelebrationAudience;
  systemUserIds: number[];
  createdBy: string | null;
  bgColor: string;
  textColor: string;
  showCrackers: boolean;
  startsAt: string | null;
  endsAt: string | null;
}): Promise<CelebrationBannerRow> {
  const sql = getSql();
  const festivalName = input.festivalName.trim();
  const message = input.message.trim();
  const systemUserIds = [...new Set(input.systemUserIds.filter((id) => Number.isInteger(id) && id > 0))];

  if (input.audience === "individual" && systemUserIds.length !== 1) {
    throw new Error("Pick one system user.");
  }
  if (input.audience === "selected" && systemUserIds.length < 1) {
    throw new Error("Pick at least one system user.");
  }
  if (input.audience !== "all" && systemUserIds.length > 200) {
    throw new Error("Pick up to 200 system users.");
  }
  if (input.startsAt && Number.isNaN(Date.parse(input.startsAt))) {
    throw new Error("Choose a valid start time.");
  }
  if (input.endsAt && Number.isNaN(Date.parse(input.endsAt))) {
    throw new Error("Choose a valid end time.");
  }
  if (input.startsAt && input.endsAt && Date.parse(input.endsAt) <= Date.parse(input.startsAt)) {
    throw new Error("End time must be after start time.");
  }

  if (input.audience !== "all") {
    const found = await sql<{ id: number }[]>`
      SELECT id FROM public.system_users
      WHERE deleted_at IS NULL AND id IN ${sql(systemUserIds)}
    `;
    if (found.length !== systemUserIds.length) {
      throw new Error("One or more selected system users were not found.");
    }
  }

  const created = await sql.begin(async (tx) => {
    const rows = await tx<{ id: number }[]>`
      INSERT INTO public.celebration_banners (
        festival_name, message, audience, bg_color, text_color, show_crackers, starts_at, ends_at, created_by
      )
      VALUES (
        ${festivalName}, ${message}, ${input.audience}, ${input.bgColor}, ${input.textColor},
        ${input.showCrackers}, ${input.startsAt}, ${input.endsAt}, ${input.createdBy}
      )
      RETURNING id
    `;
    const id = Number(rows[0]?.id);
    if (!id) throw new Error("Could not save celebration.");
    if (input.audience !== "all") {
      for (const systemUserId of systemUserIds) {
        await tx`
          INSERT INTO public.celebration_banner_targets (banner_id, system_user_id)
          VALUES (${id}, ${systemUserId})
        `;
      }
    }
    return id;
  });

  const list = await listCelebrationBanners();
  const row = list.find((item) => item.id === created);
  if (!row) throw new Error("Celebration saved, but could not be reloaded.");
  return row;
}

export async function setCelebrationBannerActive(id: number, isActive: boolean): Promise<void> {
  const sql = getSql();
  const rows = await sql<{ id: number }[]>`
    UPDATE public.celebration_banners
    SET is_active = ${isActive}, updated_at = now()
    WHERE id = ${id}
    RETURNING id
  `;
  if (!rows[0]) throw new Error("Celebration not found.");
}

export async function updateCelebrationBannerDetails(
  id: number,
  input: {
    festivalName: string;
    message: string;
    audience: CelebrationAudience;
    systemUserIds: number[];
    bgColor: string;
    textColor: string;
    showCrackers: boolean;
    startsAt: string | null;
    endsAt: string | null;
  }
): Promise<void> {
  const sql = getSql();
  const festivalName = input.festivalName.trim();
  const message = input.message.trim();
  const systemUserIds = [...new Set(input.systemUserIds.filter((value) => Number.isInteger(value) && value > 0))];

  if (!festivalName || festivalName.length > 80) {
    throw new Error("Enter a festival name.");
  }
  if (!message || message.length > 240) {
    throw new Error("Enter a banner message up to 240 characters.");
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(input.bgColor) || !/^#[0-9A-Fa-f]{6}$/.test(input.textColor)) {
    throw new Error("Choose a background color and a text color.");
  }
  if (input.audience === "individual" && systemUserIds.length !== 1) {
    throw new Error("Pick one system user.");
  }
  if (input.audience === "selected" && systemUserIds.length < 1) {
    throw new Error("Pick at least one system user.");
  }
  if (input.audience !== "all" && systemUserIds.length > 200) {
    throw new Error("Pick up to 200 system users.");
  }
  if (input.startsAt && Number.isNaN(Date.parse(input.startsAt))) {
    throw new Error("Choose a valid start time.");
  }
  if (input.endsAt && Number.isNaN(Date.parse(input.endsAt))) {
    throw new Error("Choose a valid end time.");
  }
  if (input.startsAt && input.endsAt && Date.parse(input.endsAt) <= Date.parse(input.startsAt)) {
    throw new Error("End time must be after start time.");
  }
  if (input.audience !== "all") {
    const found = await sql<{ id: number }[]>`
      SELECT id FROM public.system_users
      WHERE deleted_at IS NULL AND id IN ${sql(systemUserIds)}
    `;
    if (found.length !== systemUserIds.length) {
      throw new Error("One or more selected system users were not found.");
    }
  }

  await sql.begin(async (tx) => {
    const rows = await tx<{ id: number }[]>`
      UPDATE public.celebration_banners
      SET
        festival_name = ${festivalName},
        message = ${message},
        audience = ${input.audience},
        bg_color = ${input.bgColor.toUpperCase()},
        text_color = ${input.textColor.toUpperCase()},
        show_crackers = ${input.showCrackers},
        starts_at = ${input.startsAt},
        ends_at = ${input.endsAt},
        updated_at = now()
      WHERE id = ${id}
      RETURNING id
    `;
    if (!rows[0]) throw new Error("Celebration not found.");
    await tx`
      DELETE FROM public.celebration_banner_targets
      WHERE banner_id = ${id}
    `;
    if (input.audience !== "all") {
      for (const systemUserId of systemUserIds) {
        await tx`
          INSERT INTO public.celebration_banner_targets (banner_id, system_user_id)
          VALUES (${id}, ${systemUserId})
        `;
      }
    }
  });
}

export async function updateCelebrationBanner(
  id: number,
  input: {
    message: string;
    startsAt?: string | null;
    endsAt?: string | null;
    updateSchedule?: boolean;
  }
): Promise<void> {
  const sql = getSql();
  const nextMessage = input.message.trim();
  if (!nextMessage || nextMessage.length > 240) {
    throw new Error("Enter a banner message up to 240 characters.");
  }
  const startsAt = input.startsAt ?? null;
  const endsAt = input.endsAt ?? null;
  if (input.updateSchedule) {
    if (startsAt && Number.isNaN(Date.parse(startsAt))) {
      throw new Error("Choose a valid start time.");
    }
    if (endsAt && Number.isNaN(Date.parse(endsAt))) {
      throw new Error("Choose a valid end time.");
    }
    if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
      throw new Error("End time must be after start time.");
    }
  }
  const rows = input.updateSchedule
    ? await sql<{ id: number }[]>`
        UPDATE public.celebration_banners
        SET
          message = ${nextMessage},
          starts_at = ${startsAt},
          ends_at = ${endsAt},
          updated_at = now()
        WHERE id = ${id}
        RETURNING id
      `
    : await sql<{ id: number }[]>`
        UPDATE public.celebration_banners
        SET message = ${nextMessage}, updated_at = now()
        WHERE id = ${id}
        RETURNING id
      `;
  if (!rows[0]) throw new Error("Celebration not found.");
}

export async function deleteCelebrationBanner(id: number): Promise<void> {
  const sql = getSql();
  const rows = await sql<{ id: number }[]>`
    DELETE FROM public.celebration_banners
    WHERE id = ${id}
    RETURNING id
  `;
  if (!rows[0]) throw new Error("Celebration not found.");
}

/** Newest active in-window banner this dashboard system user should see. */
export async function getActiveCelebrationForSystemUser(
  systemUserPk: number
): Promise<ActiveDashboardCelebration | null> {
  const sql = getSql();
  const rows = await sql<
    {
      id: number;
      festival_name: string;
      message: string;
      bg_color: string;
      text_color: string;
      show_crackers: boolean;
      starts_at: Date | string | null;
      ends_at: Date | string | null;
    }[]
  >`
    SELECT b.id, b.festival_name, b.message, b.bg_color, b.text_color, b.show_crackers, b.starts_at, b.ends_at
    FROM public.celebration_banners b
    WHERE b.is_active = true
      AND (b.starts_at IS NULL OR b.starts_at <= now())
      AND (b.ends_at IS NULL OR b.ends_at >= now())
      AND (
        b.audience = 'all'
        OR (
          b.audience IN ('selected', 'individual')
          AND EXISTS (
            SELECT 1
            FROM public.celebration_banner_targets t
            WHERE t.banner_id = b.id
              AND t.system_user_id = ${systemUserPk}
          )
        )
      )
    ORDER BY b.created_at DESC
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    festivalName: row.festival_name,
    message: row.message,
    bgColor: row.bg_color || "#3ECF8E",
    textColor: row.text_color || "#FFFFFF",
    showCrackers: Boolean(row.show_crackers),
    startsAt: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    endsAt: row.ends_at ? new Date(row.ends_at).toISOString() : null,
  };
}

/** Next moment this system user's celebration banner should be checked again. */
export async function getCelebrationRefreshAt(systemUserPk: number): Promise<string | null> {
  const sql = getSql();
  const rows = await sql<{ refresh_at: Date | string | null }[]>`
    SELECT MIN(boundary) AS refresh_at
    FROM (
      SELECT b.starts_at AS boundary
      FROM public.celebration_banners b
      WHERE b.is_active = true
        AND b.starts_at IS NOT NULL
        AND b.starts_at > now()
        AND (
          b.audience = 'all'
          OR (
            b.audience IN ('selected', 'individual')
            AND EXISTS (
              SELECT 1
              FROM public.celebration_banner_targets t
              WHERE t.banner_id = b.id
                AND t.system_user_id = ${systemUserPk}
            )
          )
        )
      UNION ALL
      SELECT b.ends_at AS boundary
      FROM public.celebration_banners b
      WHERE b.is_active = true
        AND b.ends_at IS NOT NULL
        AND b.ends_at > now()
        AND (
          b.audience = 'all'
          OR (
            b.audience IN ('selected', 'individual')
            AND EXISTS (
              SELECT 1
              FROM public.celebration_banner_targets t
              WHERE t.banner_id = b.id
                AND t.system_user_id = ${systemUserPk}
            )
          )
        )
    ) boundaries
  `;
  const refreshAt = rows[0]?.refresh_at;
  return refreshAt ? new Date(refreshAt).toISOString() : null;
}

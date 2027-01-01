-- ===========================================================================
-- CheckLive — nâng cấp bộ tính năng mới + chuyển tên miền checklive.online
--  1) Nhắc sắp hết hạn trước 1 ngày (paid_1d) + cảnh báo hết hạn trên web
--  2) Bật/tắt theo dõi tên hiển thị / ảnh đại diện / tích xanh cho từng nick
--  3) Báo cáo /baocao chỉ đếm các lần chuyển LIVE ↔ DIE thật
--  4) Nhãn riêng cho nick (ví dụ: "CTV của A")
--  5) Mã quà tặng dùng làm mã giảm giá khi thanh toán VietQR
--  6) Góp ý chung + báo lỗi trạng thái nick
--
-- Chạy trong Supabase → SQL Editor → New query → dán toàn bộ file → Run.
-- An toàn khi chạy lại nhiều lần; giữ nguyên dữ liệu hiện có.
-- ===========================================================================

-- A) Cột mới cho bảng checklive_targets --------------------------------------
alter table public.checklive_targets add column if not exists label text;
alter table public.checklive_targets add column if not exists watch_name boolean not null default true;
alter table public.checklive_targets add column if not exists watch_avatar boolean not null default true;
alter table public.checklive_targets add column if not exists watch_verified boolean not null default true;
alter table public.checklive_targets add column if not exists is_verified boolean not null default false;
alter table public.checklive_targets add column if not exists verified_checked_at double precision;
update public.checklive_targets set verified_checked_at = null where coalesce(platform, 'facebook') = 'facebook';

-- B) Cột mã quà tặng cho bảng checklive_payments -----------------------------
alter table public.checklive_payments add column if not exists gift_code text;
alter table public.checklive_payments add column if not exists discount_amount integer not null default 0;
create index if not exists checklive_payments_gift_code_idx on public.checklive_payments (gift_code);

-- C) Bảng mã quà tặng + lịch sử sử dụng --------------------------------------
create table if not exists public.checklive_gift_codes (
  code text primary key,
  discount_type text not null default 'amount',   -- amount (giảm số tiền) | percent (giảm %)
  value integer not null,
  max_uses integer,                                -- null = không giới hạn
  used_count integer not null default 0,
  min_amount integer not null default 0,
  active boolean not null default true,
  note text,
  expires_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.checklive_gift_codes add column if not exists min_amount integer not null default 0;
alter table public.checklive_gift_codes add column if not exists banner_enabled boolean not null default false;
alter table public.checklive_gift_codes add column if not exists banner_text text;
create table if not exists public.checklive_gift_redemptions (
  id bigserial primary key,
  code text not null,
  uid text not null,
  payment_code text,
  original_amount integer not null default 0,
  discount_amount integer not null default 0,
  final_amount integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists checklive_gift_redemptions_code_idx on public.checklive_gift_redemptions (code);
create index if not exists checklive_gift_redemptions_uid_idx on public.checklive_gift_redemptions (uid);

-- D) Bảng góp ý / báo lỗi trạng thái -----------------------------------------
create table if not exists public.checklive_feedback (
  id bigserial primary key,
  uid text not null,
  kind text not null default 'feedback',           -- feedback (góp ý) | error (báo lỗi trạng thái)
  url text,
  message text not null,
  target_name text,
  target_status text,
  status text not null default 'new',              -- new | read | resolved
  admin_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists checklive_feedback_created_idx on public.checklive_feedback (created_at desc);
create index if not exists checklive_feedback_status_idx on public.checklive_feedback (status);
alter table public.checklive_feedback add column if not exists target_uid text;

-- E) Khoá quyền các bảng mới (chỉ service_role / hàm security definer dùng) ---
alter table public.checklive_gift_codes enable row level security;
alter table public.checklive_gift_redemptions enable row level security;
alter table public.checklive_feedback enable row level security;
revoke all on table public.checklive_gift_codes from public, anon, authenticated;
revoke all on table public.checklive_gift_redemptions from public, anon, authenticated;
revoke all on table public.checklive_feedback from public, anon, authenticated;
grant select, insert, update, delete on table public.checklive_gift_codes to service_role;
grant select, insert, update, delete on table public.checklive_gift_redemptions to service_role;
grant select, insert, update, delete on table public.checklive_feedback to service_role;
grant usage, select on sequence public.checklive_gift_redemptions_id_seq to service_role;
grant usage, select on sequence public.checklive_feedback_id_seq to service_role;

-- F) Chuyển site_url cũ (Vercel / chonanhnhanh.vn) sang tên miền mới ----------
update public.checklive_settings
   set value = 'https://checklive.online'
 where key = 'site_url'
   and (btrim(coalesce(value, '')) = ''
        or value ~* 'vercel[.]app'
        or value ~* 'chonanhnhanh[.]vn'
        or value ~* '/checklive');
insert into public.checklive_settings (key, value) values ('site_url', 'https://checklive.online')
on conflict (key) do nothing;

-- G) Đọc danh sách nick theo đúng UID Telegram của người xem (thêm nhãn + theo dõi tên/ảnh/tích xanh)
create or replace function public.checklive_user_targets(p_uid text)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at asc, x.url asc), '[]'::jsonb)
  from (
    select
      url, original_url, handle, kind, display_name, fb_uid, avatar_url, note, status, paused, platform,
      alert_mode, last_checked_at, last_changed_at, last_latency_ms, last_outcome,
      live_count, die_count, check_count, created_at, live_started_at, live_seconds_total,
      label, watch_name, watch_avatar, watch_verified, is_verified
    from public.checklive_targets
    where btrim(coalesce(p_uid, '')) ~ '^-?[0-9]{3,30}$'
      and (
        owner_uid = btrim(coalesce(p_uid, ''))
        or (
          btrim(coalesce(p_uid, '')) = btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), ''))
          and not coalesce((
            select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                        then btrim(value)::bigint > floor(extract(epoch from now()))
                        else false end
              from public.checklive_settings where key = 'admin_lock_until'
          ), false)
        )
      )
    order by created_at asc, url asc
    limit 1000
  ) x;
$$;
revoke all on function public.checklive_user_targets(text) from public, anon, authenticated;
grant execute on function public.checklive_user_targets(text) to service_role;

-- H) Thao tác trên web: thêm nhãn + bật/tắt theo dõi tên / ảnh / tích xanh ----
drop function if exists public.checklive_web_action(text, text, text, text, text, text);
drop function if exists public.checklive_web_action(text, text, text, text, text);
drop function if exists public.checklive_web_action(text, text, text, text, text, text, text, boolean, boolean, boolean);
create or replace function public.checklive_web_action(
  p_action text,
  p_url text,
  p_note text default null,
  p_name text default null,
  p_owner_uid text default null,
  p_alert_mode text default null,
  p_label text default null,
  p_watch_name boolean default null,
  p_watch_avatar boolean default null,
  p_watch_verified boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner text := btrim(coalesce(p_owner_uid, ''));
  v_url text := btrim(coalesce(p_url, ''));
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_ok boolean := false;
  v_norm jsonb;
  v_nurl text;
  v_note text;
  v_platform text;
  v_alert_mode text := lower(btrim(coalesce(p_alert_mode, '')));
  v_label text := left(btrim(regexp_replace(coalesce(p_label, ''), '\s+', ' ', 'g')), 120);
  v_t record;
  v_count int := 0;
  v_admin text := btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), ''));
begin
  if v_owner !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object(
      'ok', false, 'error', 'uid',
      'message', 'Cần UID Telegram hợp lệ để xem và thao tác trên danh sách của bạn.'
    );
  end if;
  if v_action not in ('pause_all', 'resume_all') and v_url = '' then
    return jsonb_build_object('ok', false, 'error', 'url');
  end if;

  if v_action = 'add' then
    -- Nhận link Instagram / TikTok trước; còn lại chuẩn hoá theo Facebook
    v_norm := public.checklive_normalize_social(p_url);
    if coalesce(v_norm ->> 'error', '') = 'not_social' then
      v_norm := public.checklive_normalize_target(p_url);
    end if;
    if coalesce((v_norm ->> 'ok')::boolean, false) is not true then
      return jsonb_build_object(
        'ok', false,
        'error', coalesce(v_norm ->> 'error', 'url'),
        'message', coalesce(v_norm ->> 'message', 'Link không hợp lệ.')
      );
    end if;
    v_platform := coalesce(nullif(v_norm ->> 'platform', ''), 'facebook');
    v_nurl := v_norm ->> 'url';
    -- Tránh trùng link/nick: cùng URL, cùng nền tảng + username, hoặc cùng UID Facebook (kể cả khác dạng link)
    if exists (
      select 1 from public.checklive_targets t
      where t.url = v_nurl
         or (
           coalesce(nullif(lower(btrim(t.platform)), ''), 'facebook') = lower(v_platform)
           and btrim(coalesce(v_norm ->> 'handle', '')) <> ''
           and lower(btrim(coalesce(t.handle, ''))) = lower(btrim(v_norm ->> 'handle'))
         )
         or (
           lower(v_platform) = 'facebook'
           and coalesce(v_norm ->> 'kind', '') in ('profile', 'page')
           and btrim(coalesce(v_norm ->> 'handle', '')) <> ''
           and coalesce(t.fb_uid, '') = btrim(v_norm ->> 'handle')
         )
    ) then
      -- Không tiết lộ nick đang thuộc UID nào; chỉ báo đã có trong hệ thống.
      return jsonb_build_object(
        'ok', false, 'error', 'exists',
        'message', 'Nick này đã có trong danh sách theo dõi.',
        'url', v_nurl
      );
    end if;
    -- Ghi chú: tối đa 300 ký tự, gộp xuống dòng/khoảng trắng để không chèn dòng giả vào cảnh báo Telegram
    v_note := left(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), 300);
    insert into public.checklive_targets
      (url, original_url, handle, kind, note, status, paused, created_at, fb_uid, owner_uid, platform)
    values (
      v_nurl,
      left(btrim(p_url), 500),
      v_norm ->> 'handle',
      v_norm ->> 'kind',
      nullif(v_note, ''),
      'pending',
      false,
      floor(extract(epoch from now()))::double precision,
      case when v_platform = 'facebook' and (v_norm ->> 'kind') in ('profile', 'page') then v_norm ->> 'handle' else null end,
      v_owner,
      v_platform
    )
    on conflict (url) do nothing;
    if not found then
      return jsonb_build_object(
        'ok', false, 'error', 'exists',
        'message', 'Nick này đã có trong danh sách theo dõi.',
        'url', v_nurl
      );
    end if;
    update public.checklive_targets
       set label = nullif(v_label, ''),
           watch_name = coalesce(p_watch_name, true),
           watch_avatar = coalesce(p_watch_avatar, true),
           watch_verified = coalesce(p_watch_verified, true)
     where url = v_nurl;
    return jsonb_build_object(
      'ok', true,
      'url', v_nurl,
      'handle', v_norm ->> 'handle',
      'kind', v_norm ->> 'kind',
      'platform', v_platform
    );
  end if;

  -- Tạm khoá admin (admin_lock_until > now) → admin chỉ thao tác được nick của chính mình như người dùng thường
  if v_admin <> '' and coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false) then
    v_admin := '';
  end if;

  if v_action = 'pause_all' then
    update public.checklive_targets set paused = true where owner_uid = v_owner or (v_admin <> '' and owner_uid = v_admin);
    get diagnostics v_count = row_count;
    return jsonb_build_object('ok', true, 'updated', v_count);
  elsif v_action = 'resume_all' then
    update public.checklive_targets set paused = false where owner_uid = v_owner or (v_admin <> '' and owner_uid = v_admin);
    get diagnostics v_count = row_count;
    return jsonb_build_object('ok', true, 'updated', v_count);
  elsif v_action = 'check' then
    -- Trả thông tin nick để workflow web dò ngay (không đổi dữ liệu ở đây); giới hạn 15 giây/lần/nick
    select url, handle, kind, platform, last_checked_at into v_t
      from public.checklive_targets
     where url = v_url and (owner_uid = v_owner or (v_admin <> '' and v_owner = v_admin));
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
    if v_t.last_checked_at is not null and v_t.last_checked_at > (extract(epoch from now()) - 15) then
      return jsonb_build_object('ok', false, 'error', 'rate', 'message', 'Nick vừa được kiểm tra ít giây trước — thử lại sau 15 giây.');
    end if;
    return jsonb_build_object('ok', true, 'url', v_t.url, 'handle', v_t.handle, 'kind', v_t.kind,
      'platform', coalesce(nullif(v_t.platform, ''), 'facebook'));
  elsif v_action = 'pause' then
    update public.checklive_targets set paused = true where url = v_url and (owner_uid = v_owner or (v_admin <> '' and v_owner = v_admin));
    v_ok := found;
  elsif v_action = 'resume' then
    update public.checklive_targets set paused = false where url = v_url and (owner_uid = v_owner or (v_admin <> '' and v_owner = v_admin));
    v_ok := found;
  elsif v_action = 'delete' then
    delete from public.checklive_targets where url = v_url and (owner_uid = v_owner or (v_admin <> '' and v_owner = v_admin));
    v_ok := found;
  elsif v_action = 'edit' then
    -- Tên hiển thị + ghi chú + nhãn + cài đặt cảnh báo/theo dõi do người dùng nhập:
    -- cắt ngắn, bỏ ký tự điều khiển/xuống dòng (tránh chèn dòng giả vào tin cảnh báo Telegram).
    update public.checklive_targets
       set note = nullif(left(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), 300), ''),
           display_name = coalesce(nullif(left(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 120), ''), display_name),
           alert_mode = case when v_alert_mode in ('all', 'live', 'die', 'off') then v_alert_mode else alert_mode end,
           label = case when p_label is null then label else nullif(v_label, '') end,
           watch_name = coalesce(p_watch_name, watch_name),
           watch_avatar = coalesce(p_watch_avatar, watch_avatar),
           watch_verified = coalesce(p_watch_verified, watch_verified)
     where url = v_url and (owner_uid = v_owner or (v_admin <> '' and v_owner = v_admin));
    v_ok := found;
  else
    return jsonb_build_object('ok', false, 'error', 'action');
  end if;

  if v_ok then
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_build_object('ok', false, 'error', 'not_found');
end;
$$;
revoke all on function public.checklive_web_action(text, text, text, text, text, text, text, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.checklive_web_action(text, text, text, text, text, text, text, boolean, boolean, boolean) to service_role;
-- I) Quyền dùng + cảnh báo sắp hết hạn (còn ≤ 1 ngày với gói trả phí, ≤ 3 giờ với dùng thử)
create or replace function public.checklive_member_access(p_uid text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_uid, ''));
  v_admin text;
  v_trial_hours int := 24;
  v_price int := 30000;
  v_price3 int := 80000;
  v_price6 int := 150000;
  v_price12 int := 300000;
  v_days int := 30;
  v_trial_end timestamptz;
  v_paid_until timestamptz;
  v_referral text;
  v_wallet bigint := 0;
  v_quiet_enabled boolean := false;
  v_quiet_start int := 22;
  v_quiet_end int := 6;
  v_locked boolean := false;
  v_remaining int := 0;
  v_warn text := '';
  v_expires timestamptz;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  if v_admin <> '' and v_uid = v_admin
     and not coalesce((
       select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                   then btrim(value)::bigint > floor(extract(epoch from now()))
                   else false end
         from public.checklive_settings where key = 'admin_lock_until'
     ), false) then
    return jsonb_build_object('ok', true, 'reason', 'admin', 'admin', true);
  end if;
  select greatest(1, least(coalesce(nullif(btrim(value), '')::int, 24), 720)) into v_trial_hours
    from public.checklive_settings where key = 'trial_hours';
  v_trial_hours := coalesce(v_trial_hours, 24);
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 30000)) into v_price
    from public.checklive_settings where key = 'price_vnd';
  v_price := coalesce(v_price, 30000);
  select greatest(1, least(coalesce(nullif(btrim(value), '')::int, 30), 3650)) into v_days
    from public.checklive_settings where key = 'paid_days';
  v_days := coalesce(v_days, 30);
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 80000)) into v_price3
    from public.checklive_settings where key = 'price_3m';
  v_price3 := coalesce(v_price3, 80000);
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 150000)) into v_price6
    from public.checklive_settings where key = 'price_6m';
  v_price6 := coalesce(v_price6, 150000);
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 300000)) into v_price12
    from public.checklive_settings where key = 'price_12m';
  v_price12 := coalesce(v_price12, 300000);
  insert into public.checklive_members (uid, trial_started_at, trial_ends_at)
  values (v_uid, now(), now() + make_interval(hours => v_trial_hours))
  on conflict (uid) do nothing;
  -- Mỗi tài khoản có mã giới thiệu cố định (CL + 8 ký tự) để người khác nhập khi thanh toán
  update public.checklive_members
     set referral_code = 'CL' || upper(substr(encode(digest(uid, 'sha256'), 'hex'), 1, 8))
   where uid = v_uid and coalesce(referral_code, '') = '';
  select trial_ends_at, paid_until, referral_code, wallet_balance, quiet_enabled, quiet_start, quiet_end, locked
    into v_trial_end, v_paid_until, v_referral, v_wallet, v_quiet_enabled, v_quiet_start, v_quiet_end, v_locked
    from public.checklive_members where uid = v_uid;
  if coalesce(v_locked, false) then
    return jsonb_build_object('ok', false, 'error', 'locked', 'reason', 'locked',
      'message', 'Tài khoản CheckLive của bạn đã bị khoá. Vui lòng liên hệ quản trị viên để được hỗ trợ.');
  end if;
  if v_paid_until is not null and v_paid_until > now() then
    v_remaining := greatest(0, floor(extract(epoch from (v_paid_until - now())))::int);
    v_warn := case when v_remaining <= 86400 then 'paid_1d' else '' end;
    return jsonb_build_object('ok', true, 'reason', 'paid', 'trial_ends_at', floor(extract(epoch from v_trial_end)), 'paid_until', floor(extract(epoch from v_paid_until)), 'price', v_price, 'days', v_days,
      'packages', jsonb_build_object('1', v_price, '3', v_price3, '6', v_price6, '12', v_price12),
      'referral_code', coalesce(v_referral, ''), 'wallet_balance', coalesce(v_wallet, 0)::bigint,
      'quiet_enabled', coalesce(v_quiet_enabled, false), 'quiet_start', coalesce(v_quiet_start, 22), 'quiet_end', coalesce(v_quiet_end, 6),
      'expires_at', floor(extract(epoch from v_paid_until)), 'remaining_seconds', v_remaining, 'expiry_warning', v_warn);
  end if;
  if v_trial_end is not null and v_trial_end > now() then
    v_remaining := greatest(0, floor(extract(epoch from (v_trial_end - now())))::int);
    v_warn := case when v_remaining <= 10800 then 'trial_3h' else '' end;
    return jsonb_build_object('ok', true, 'reason', 'trial', 'trial_ends_at', floor(extract(epoch from v_trial_end)), 'paid_until', null, 'price', v_price, 'days', v_days,
      'packages', jsonb_build_object('1', v_price, '3', v_price3, '6', v_price6, '12', v_price12),
      'referral_code', coalesce(v_referral, ''), 'wallet_balance', coalesce(v_wallet, 0)::bigint,
      'quiet_enabled', coalesce(v_quiet_enabled, false), 'quiet_start', coalesce(v_quiet_start, 22), 'quiet_end', coalesce(v_quiet_end, 6),
      'expires_at', floor(extract(epoch from v_trial_end)), 'remaining_seconds', v_remaining, 'expiry_warning', v_warn);
  end if;
  return jsonb_build_object('ok', false, 'error', 'payment_required', 'trial_ends_at', floor(extract(epoch from v_trial_end)), 'paid_until', floor(extract(epoch from v_paid_until)), 'price', v_price, 'days', v_days,
    'packages', jsonb_build_object('1', v_price, '3', v_price3, '6', v_price6, '12', v_price12),
    'referral_code', coalesce(v_referral, ''), 'wallet_balance', coalesce(v_wallet, 0)::bigint,
    'quiet_enabled', coalesce(v_quiet_enabled, false), 'quiet_start', coalesce(v_quiet_start, 22), 'quiet_end', coalesce(v_quiet_end, 6),
    'expires_at', floor(extract(epoch from v_paid_until)), 'remaining_seconds', 0, 'expiry_warning', '');
end;
$$;

-- J) Mã quà tặng: kiểm tra thử (dùng trên web khi khách nhập mã) -----------------
create or replace function public.checklive_gift_check(p_code text, p_months integer default 1)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_months int := greatest(1, least(coalesce(p_months, 1), 12));
  v_price int := 30000;
  v_price3 int := 80000;
  v_price6 int := 150000;
  v_price12 int := 300000;
  v_base int;
  v_discount int := 0;
  v_final int;
  g record;
begin
  if v_code !~ '^[A-Z0-9_-]{3,24}$' then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng không hợp lệ.');
  end if;
  select * into g from public.checklive_gift_codes where code = v_code;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng không tồn tại. Vui lòng kiểm tra lại hoặc để trống.');
  end if;
  if not coalesce(g.active, true) then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng đã bị tắt hoặc đã dùng hết.');
  end if;
  if g.expires_at is not null and g.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng đã hết hạn.');
  end if;
  if g.max_uses is not null and g.used_count + (select count(*) from public.checklive_payments p where p.gift_code = v_code and p.status = 'pending' and p.expires_at > now()) >= g.max_uses then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng đã hết lượt sử dụng.');
  end if;
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 30000)) into v_price from public.checklive_settings where key = 'price_vnd';
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 80000)) into v_price3 from public.checklive_settings where key = 'price_3m';
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 150000)) into v_price6 from public.checklive_settings where key = 'price_6m';
  select greatest(1000, coalesce(nullif(btrim(value), '')::int, 300000)) into v_price12 from public.checklive_settings where key = 'price_12m';
  v_price := coalesce(greatest(coalesce(v_price, 30000), 1000), 30000);
  v_price3 := coalesce(greatest(coalesce(v_price3, 80000), 1000), 80000);
  v_price6 := coalesce(greatest(coalesce(v_price6, 150000), 1000), 150000);
  v_price12 := coalesce(greatest(coalesce(v_price12, 300000), 1000), 300000);
  if v_months = 3 then v_base := v_price3;
  elsif v_months = 6 then v_base := v_price6;
  elsif v_months = 12 then v_base := v_price12;
  else v_base := v_price * v_months;
  end if;
  if v_base < coalesce(g.min_amount, 0) then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Đơn hàng chưa đủ điều kiện dùng mã quà tặng này.');
  end if;
  if lower(coalesce(g.discount_type, 'amount')) = 'percent' then
    v_discount := floor(v_base * greatest(0, least(coalesce(g.value, 0), 100)) / 100);
  else
    v_discount := greatest(0, coalesce(g.value, 0));
  end if;
  -- Giữ tối thiểu 1.000đ để vẫn tạo được mã QR chuyển khoản
  v_discount := least(v_discount, greatest(0, v_base - 1000));
  if v_discount <= 0 then
    return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng không giảm thêm cho gói này.');
  end if;
  v_final := v_base - v_discount;
  return jsonb_build_object('ok', true, 'code', g.code, 'discount_type', g.discount_type, 'value', g.value,
    'base_amount', v_base, 'discount_amount', v_discount, 'final_amount', v_final, 'months', v_months,
    'note', coalesce(g.note, ''),
    'expires_at', case when g.expires_at is not null then floor(extract(epoch from g.expires_at)) else null end);
end;
$$;

-- K) Tạo (hoặc dùng lại) mã thanh toán VietQR; hỗ trợ mã quà tặng giảm giá ------
drop function if exists public.checklive_payment_start(text, integer);
drop function if exists public.checklive_payment_start(text, integer, text);
create or replace function public.checklive_payment_start(p_uid text, p_months integer default 1, p_ref_code text default null, p_gift_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_uid, ''));
  v_months int := greatest(1, least(coalesce(p_months, 1), 12));
  v_price int := 30000;
  v_price3 int := 80000;
  v_price6 int := 150000;
  v_price12 int := 300000;
  v_days int := 30;
  v_amount int;
  v_base_amount int;
  v_discount int := 0;
  v_total_days int;
  v_ref_input text := upper(btrim(coalesce(p_ref_code, '')));
  v_gift_code text := upper(btrim(coalesce(p_gift_code, '')));
  v_referrer text;
  v_bank text;
  v_acc text;
  v_holder text;
  v_code text;
  v_expires timestamptz;
  v_qr text;
  g record;
  r record;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  if coalesce((public.checklive_member_access(v_uid) ->> 'reason'), '') = 'admin' then
    return jsonb_build_object('ok', false, 'error', 'admin');
  end if;
  select coalesce(nullif(btrim(value), '')::int, 30000) into v_price from public.checklive_settings where key = 'price_vnd';
  select coalesce(nullif(btrim(value), '')::int, 30) into v_days from public.checklive_settings where key = 'paid_days';
  select coalesce(nullif(btrim(value), '')::int, 80000) into v_price3 from public.checklive_settings where key = 'price_3m';
  select coalesce(nullif(btrim(value), '')::int, 150000) into v_price6 from public.checklive_settings where key = 'price_6m';
  select coalesce(nullif(btrim(value), '')::int, 300000) into v_price12 from public.checklive_settings where key = 'price_12m';
  v_price := coalesce(greatest(v_price, 1000), 30000);
  v_price3 := coalesce(greatest(v_price3, 1000), 80000);
  v_price6 := coalesce(greatest(v_price6, 1000), 150000);
  v_price12 := coalesce(greatest(v_price12, 1000), 300000);
  v_days := coalesce(greatest(v_days, 1), 30);
  -- Giá gói cước: 1 tháng 30k, 3 tháng 80k, 6 tháng 150k, 12 tháng 300k (cấu hình trong checklive_settings)
  if v_months = 3 then
    v_amount := v_price3;
    v_total_days := v_days * 3;
  elsif v_months = 6 then
    v_amount := v_price6;
    v_total_days := v_days * 6;
  elsif v_months = 12 then
    v_amount := v_price12;
    v_total_days := v_days * 12;
  else
    v_amount := v_price * v_months;
    v_total_days := v_days * v_months;
  end if;
  -- Mã giới thiệu: hợp lệ, không phải của chính mình → ghi nhận người giới thiệu để cộng 10% khi thanh toán thành công
  if v_ref_input <> '' then
    select uid into v_referrer
      from public.checklive_members
     where upper(coalesce(referral_code, '')) = v_ref_input
     limit 1;
    if v_referrer is null then
      return jsonb_build_object('ok', false, 'error', 'ref_code', 'message', 'Mã giới thiệu không hợp lệ. Vui lòng kiểm tra lại hoặc để trống.');
    end if;
    if v_referrer = v_uid then
      return jsonb_build_object('ok', false, 'error', 'ref_self', 'message', 'Không thể dùng mã giới thiệu của chính mình.');
    end if;
  end if;
  -- Mã quà tặng: giảm giá trực tiếp trên số tiền QR (giữ tối thiểu 1.000đ)
  if v_gift_code <> '' then
    select * into g from public.checklive_gift_codes where code = v_gift_code for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng không tồn tại. Vui lòng kiểm tra lại hoặc để trống.');
    end if;
    if not coalesce(g.active, true) then
      return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng đã bị tắt hoặc đã dùng hết.');
    end if;
    if g.expires_at is not null and g.expires_at <= now() then
      return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng đã hết hạn.');
    end if;
    if g.max_uses is not null and g.used_count + (select count(*) from public.checklive_payments p where p.gift_code = v_gift_code and p.status = 'pending' and p.expires_at > now()) >= g.max_uses then
      return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng đã hết lượt sử dụng.');
    end if;
    if v_amount < coalesce(g.min_amount, 0) then
      return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Đơn hàng chưa đủ điều kiện dùng mã quà tặng này.');
    end if;
    if lower(coalesce(g.discount_type, 'amount')) = 'percent' then
      v_discount := floor(v_amount * greatest(0, least(coalesce(g.value, 0), 100)) / 100);
    else
      v_discount := greatest(0, coalesce(g.value, 0));
    end if;
    v_discount := least(v_discount, greatest(0, v_amount - 1000));
    if v_discount <= 0 then
      return jsonb_build_object('ok', false, 'error', 'gift_code', 'message', 'Mã quà tặng không giảm thêm cho gói này.');
    end if;
    v_base_amount := v_amount;
    v_amount := v_base_amount - v_discount;
  else
    v_gift_code := '';
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'bank_code'), '')) into v_bank;
  select btrim(coalesce((select value from public.checklive_settings where key = 'bank_account_no'), '')) into v_acc;
  select btrim(coalesce((select value from public.checklive_settings where key = 'bank_account_name'), '')) into v_holder;
  if v_bank = '' or v_acc = '' or v_holder = '' then
    return jsonb_build_object('ok', false, 'error', 'bank', 'message', 'Chưa cấu hình tài khoản ngân hàng nhận tiền.');
  end if;
  -- Dùng lại mã đang chờ còn hạn CÙNG số tiền/số ngày/mã giới thiệu/mã quà tặng; khác thì tạo mã mới
  select * into r from public.checklive_payments
   where uid = v_uid and status = 'pending' and expires_at > now()
     and amount = v_amount and days = v_total_days
     and coalesce(referrer_uid, '') = coalesce(v_referrer, '')
     and coalesce(gift_code, '') = v_gift_code
   order by created_at desc limit 1;
  if found then
    return jsonb_build_object('ok', true, 'code', r.code, 'amount', r.amount, 'days', r.days,
      'qr_url', r.qr_url, 'expires_at', floor(extract(epoch from r.expires_at)),
      'bank_code', v_bank, 'bank_account_no', v_acc, 'bank_account_name', v_holder,
      'referral_code', coalesce(r.referral_code, ''), 'referrer_uid', coalesce(r.referrer_uid, ''),
      'gift_code', coalesce(r.gift_code, ''), 'discount_amount', coalesce(r.discount_amount, 0),
      'base_amount', r.amount + coalesce(r.discount_amount, 0));
  end if;
  v_expires := now() + interval '15 minutes';
  loop
    v_code := 'SEVQR' || lpad((floor(random() * 900000) + 100000)::int::text, 6, '0');
    exit when not exists (select 1 from public.checklive_payments where code = v_code);
  end loop;
  v_qr := 'https://qr.sepay.vn/img?acc=' || v_acc || '&bank=' || v_bank || '&amount=' || v_amount || '&des=' || v_code || '&template=compact';
  insert into public.checklive_payments (code, uid, amount, days, status, qr_url, expires_at, referral_code, referrer_uid, gift_code, discount_amount)
  values (v_code, v_uid, v_amount, v_total_days, 'pending', v_qr, v_expires, nullif(v_ref_input, ''), v_referrer, nullif(v_gift_code, ''), v_discount);
  return jsonb_build_object('ok', true, 'code', v_code, 'amount', v_amount, 'days', v_total_days,
    'qr_url', v_qr, 'expires_at', floor(extract(epoch from v_expires)),
    'bank_code', v_bank, 'bank_account_no', v_acc, 'bank_account_name', v_holder,
    'referral_code', coalesce(v_ref_input, ''), 'referrer_uid', coalesce(v_referrer, ''),
    'gift_code', coalesce(v_gift_code, ''), 'discount_amount', coalesce(v_discount, 0),
    'base_amount', coalesce(v_base_amount, v_amount + v_discount));
end;
$$;

-- L) Trạng thái thanh toán (kèm thông tin mã quà tặng) --------------------------
create or replace function public.checklive_payment_status(p_uid text, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_uid, ''));
  v_code text := upper(btrim(coalesce(p_code, '')));
  r record;
  v_paid_until timestamptz;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select * into r from public.checklive_payments where code = v_code and uid = v_uid;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'code');
  end if;
  if r.status = 'pending' and r.expires_at <= now() then
    update public.checklive_payments set status = 'expired' where code = v_code and status = 'pending';
    r.status := 'expired';
  end if;
  select paid_until into v_paid_until from public.checklive_members where uid = v_uid;
  return jsonb_build_object('ok', true, 'status', r.status, 'code', r.code, 'amount', r.amount, 'days', r.days,
    'paid_at', floor(extract(epoch from r.paid_at)), 'paid_until', floor(extract(epoch from v_paid_until)),
    'gift_code', coalesce(r.gift_code, ''), 'discount_amount', coalesce(r.discount_amount, 0),
    'base_amount', r.amount + coalesce(r.discount_amount, 0));
end;
$$;

-- M) SePay gọi webhook → xác nhận giao dịch (chống trùng theo transaction_id; ghi nhận mã quà tặng)
create or replace function public.checklive_payment_confirm(
  p_transaction_id text,
  p_content text,
  p_amount integer,
  p_ref text default null,
  p_raw jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_txn text := left(coalesce(nullif(btrim(coalesce(p_transaction_id, '')), ''), md5(coalesce(p_raw::text, p_content, ''))), 200);
  v_content text := coalesce(p_content, '');
  v_code text;
  v_amount int := coalesce(p_amount, 0);
  r record;
  v_paid timestamptz;
  v_token text;
  v_text text;
  v_reward bigint := 0;
  v_app_id text;
  v_api_key text;
  v_site text;
  v_push_title text;
  v_push_body text;
begin
  -- Chỉ nhận tiền vào; tiền ra / bản ghi lạ bị bỏ qua (defense-in-depth cùng kiểm tra ở workflow)
  if coalesce(p_raw ->> 'transferType', 'in') <> 'in' then
    return jsonb_build_object('ok', true, 'ignored', true);
  end if;
  insert into public.checklive_sepay_events (transaction_id, content, amount, raw)
  values (v_txn, v_content, v_amount, p_raw)
  on conflict (transaction_id) do nothing;
  if not found then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  v_code := upper(substring(v_content from 'SEVQR[0-9]{6}'));
  if coalesce(v_code, '') = '' then
    return jsonb_build_object('ok', true, 'matched', false);
  end if;
  update public.checklive_sepay_events set payment_code = v_code where transaction_id = v_txn;
  -- Khoá dòng thanh toán (FOR UPDATE) để 2 webhook đến đồng thời không thể cùng cộng ngày cho 1 mã QR
  select * into r from public.checklive_payments
   where code = v_code and status = 'pending' and expires_at > now() and amount <= v_amount
   for update;
  if not found then
    return jsonb_build_object('ok', true, 'matched', false, 'code', v_code);
  end if;
  update public.checklive_payments
     set status = 'paid', paid_at = now(), transaction_id = v_txn,
         reference_code = coalesce(p_ref, ''), raw = p_raw
   where code = v_code and status = 'pending';
  -- Mã quà tặng đã dùng: tăng lượt sử dụng + ghi lịch sử (chỉ 1 lần cho mỗi giao dịch đã khoá)
  if coalesce(r.gift_code, '') <> '' then
    update public.checklive_gift_codes
       set used_count = used_count + 1,
           active = case when max_uses is not null and used_count + 1 >= max_uses then false else active end,
           updated_at = now()
     where code = r.gift_code;
    insert into public.checklive_gift_redemptions (code, uid, payment_code, original_amount, discount_amount, final_amount)
    values (r.gift_code, r.uid, v_code, r.amount + coalesce(r.discount_amount, 0), coalesce(r.discount_amount, 0), r.amount);
  end if;
  update public.checklive_members
     set paid_until = greatest(now(), coalesce(paid_until, trial_ends_at, now())) + make_interval(days => r.days),
         updated_at = now()
   where uid = r.uid
  returning paid_until into v_paid;
  -- Mã giới thiệu: cộng 10% số tiền khách nạp vào ví người giới thiệu (chỉ 1 lần cho mỗi giao dịch đã khoá)
  if coalesce(r.referrer_uid, '') ~ '^-?[0-9]{3,30}$' and r.referrer_uid <> r.uid and r.amount > 0 then
    v_reward := floor(r.amount * 10 / 100)::bigint;
    if v_reward > 0 then
      insert into public.checklive_members (uid, wallet_balance)
      values (r.referrer_uid, v_reward)
      on conflict (uid) do update
        set wallet_balance = coalesce(public.checklive_members.wallet_balance, 0) + v_reward,
            updated_at = now();
      insert into public.checklive_wallet_tx (uid, amount, kind, payment_code, from_uid)
      values (r.referrer_uid, v_reward, 'referral', v_code, r.uid);
      update public.checklive_payments set referral_reward = v_reward where code = v_code;
    end if;
  end if;
  -- Báo ngay cho khách qua Telegram bot rằng đã nhận thanh toán và gia hạn bao lâu
  begin
    select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_bot_token'), '')) into v_token;
    if v_token <> '' and r.uid ~ '^-?[0-9]{3,30}$' then
      v_text := '✅ CheckLive đã nhận thanh toán ' || replace(to_char(r.amount, 'FM999,999,999'), ',', '.') || 'đ' || E'\n'
        || '💳 Gói sử dụng: ' || r.days || ' ngày' || E'\n'
        || case when coalesce(r.gift_code, '') <> '' then ('🎁 Mã quà tặng: ' || r.gift_code || ' (giảm ' || replace(to_char(coalesce(r.discount_amount, 0), 'FM999,999,999'), ',', '.') || 'đ)' || E'\n') else '' end
        || '📅 Hạn sử dụng đến: ' || to_char(v_paid at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS DD/MM/YYYY') || ' (giờ VN)' || E'\n'
        || 'Cảm ơn bạn đã gia hạn CheckLive!';
      perform net.http_post(
        url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
        body := jsonb_build_object('chat_id', r.uid, 'text', v_text, 'disable_web_page_preview', true),
        headers := jsonb_build_object('Content-Type', 'application/json'),
        timeout_milliseconds := 5000
      );
      -- Báo cho người giới thiệu biết vừa được cộng hoa hồng vào ví
      if v_reward > 0 and r.referrer_uid ~ '^-?[0-9]{3,30}$' then
        perform net.http_post(
          url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
          body := jsonb_build_object(
            'chat_id', r.referrer_uid,
            'text', '💰 CheckLive — Bạn nhận ' || replace(to_char(v_reward, 'FM999,999,999'), ',', '.') || 'đ hoa hồng giới thiệu' || E'\n'
              || '👤 Từ UID ' || r.uid || ' thanh toán ' || replace(to_char(r.amount, 'FM999,999,999'), ',', '.') || 'đ' || E'\n'
              || '💼 Số dư ví: xem trên trang CheckLive',
            'disable_web_page_preview', true
          ),
          headers := jsonb_build_object('Content-Type', 'application/json'),
          timeout_milliseconds := 5000
        );
      end if;
    end if;
  exception when others then null;
  end;
  -- Báo trên ứng dụng (OneSignal) tới đúng thiết bị đã đăng nhập UID này — cùng nội dung với Telegram
  begin
    select btrim(coalesce((select value from public.checklive_settings where key = 'onesignal_app_id'), '')) into v_app_id;
    select btrim(coalesce((select value from public.checklive_settings where key = 'onesignal_api_key'), '')) into v_api_key;
    if v_app_id <> '' and v_api_key <> '' and v_paid is not null and r.uid ~ '^-?[0-9]{3,30}$' then
      select btrim(coalesce((select value from public.checklive_settings where key = 'site_url'), '')) into v_site;
      if v_site = '' or v_site ~* 'chonanhnhanh[.]vn' or v_site ~* 'vercel[.]app' then
        v_site := 'https://checklive.online';
      end if;
      v_push_title := '✅ CheckLive — Thanh toán thành công';
      v_push_body := 'Đã cộng ' || r.days || ' ngày · Hạn sử dụng đến '
        || to_char(v_paid at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:ss DD/MM/YYYY') || ' (giờ VN)';
      perform net.http_post(
        url := 'https://api.onesignal.com/notifications',
        body := jsonb_build_object(
          'app_id', v_app_id,
          'target_channel', 'push',
          'include_aliases', jsonb_build_object('external_id', jsonb_build_array(r.uid)),
          'headings', jsonb_build_object('en', v_push_title),
          'contents', jsonb_build_object('en', v_push_body),
          'url', rtrim(v_site, '/') || '/?paid=1'
        ),
        headers := jsonb_build_object('Content-Type', 'application/json; charset=utf-8', 'Authorization', 'Key ' || v_api_key),
        timeout_milliseconds := 5000
      );
    end if;
  exception when others then null;
  end;
  return jsonb_build_object('ok', true, 'matched', true, 'uid', r.uid, 'code', v_code, 'amount', r.amount, 'days', r.days, 'paid_until', floor(extract(epoch from v_paid)),
    'referral_reward', v_reward, 'referrer_uid', coalesce(r.referrer_uid, ''),
    'gift_code', coalesce(r.gift_code, ''), 'discount_amount', coalesce(r.discount_amount, 0));
end;
$$;
revoke all on function public.checklive_member_access(text) from public, anon, authenticated;
grant execute on function public.checklive_member_access(text) to service_role;
revoke all on function public.checklive_gift_check(text, integer) from public, anon, authenticated;
grant execute on function public.checklive_gift_check(text, integer) to service_role;
revoke all on function public.checklive_payment_start(text, integer, text, text) from public, anon, authenticated;
grant execute on function public.checklive_payment_start(text, integer, text, text) to service_role;
revoke all on function public.checklive_payment_status(text, text) from public, anon, authenticated;
grant execute on function public.checklive_payment_status(text, text) to service_role;
revoke all on function public.checklive_payment_confirm(text, text, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.checklive_payment_confirm(text, text, integer, text, jsonb) to service_role;

-- N) Quản trị mã quà tặng (chỉ admin): list | create | toggle | delete -----------
create or replace function public.checklive_admin_gift(
  p_admin_uid text,
  p_action text,
  p_code text default null,
  p_discount_type text default 'amount',
  p_value integer default 0,
  p_max_uses integer default null,
  p_expires_at double precision default null,
  p_note text default null,
  p_active boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_admin_uid, ''));
  v_action text := lower(btrim(coalesce(p_action, 'list')));
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_type text := lower(btrim(coalesce(p_discount_type, 'amount')));
  v_value int := coalesce(p_value, 0);
  v_max int := p_max_uses;
  v_note text := left(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), 300);
  v_expires timestamptz := case when p_expires_at is not null and p_expires_at > 0 then to_timestamp(p_expires_at) else null end;
  v_admin text;
  v_locked boolean := false;
  v_items jsonb := '[]'::jsonb;
  v_active boolean;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  select coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false) into v_locked;
  if v_admin = '' or v_uid <> v_admin or v_locked then
    return jsonb_build_object('ok', false, 'error', 'admin');
  end if;
  if v_action = 'list' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into v_items
      from (
        select g.code, g.discount_type, g.value, g.max_uses, g.used_count, g.banner_enabled, coalesce(g.banner_text, '') as banner_text,
          (select count(*)::int from public.checklive_payments p
            where p.gift_code = g.code and p.status = 'pending' and p.expires_at > now()) as pending_count,
          g.active,
          (g.expires_at is not null and g.expires_at <= now()) as expired,
          case when g.expires_at is not null then floor(extract(epoch from g.expires_at)) else null end as expires_at,
          coalesce(g.note, '') as note,
          floor(extract(epoch from g.created_at)) as created_at
        from public.checklive_gift_codes g
        order by g.created_at desc
        limit 100
      ) x;
    return jsonb_build_object('ok', true, 'gifts', v_items);
  elsif v_action = 'create' then
    if v_code = '' then
      loop
        v_code := 'GIFT' || upper(substr(encode(gen_random_bytes(3), 'hex'), 1, 6));
        exit when not exists (select 1 from public.checklive_gift_codes where code = v_code);
      end loop;
    end if;
    if v_code !~ '^[A-Z0-9_-]{3,24}$' then
      return jsonb_build_object('ok', false, 'error', 'code', 'message', 'Mã quà tặng chỉ gồm chữ, số, gạch ngang/gạch dưới (3–24 ký tự).');
    end if;
    if exists (select 1 from public.checklive_gift_codes where code = v_code) then
      return jsonb_build_object('ok', false, 'error', 'exists', 'message', 'Mã quà tặng này đã tồn tại.');
    end if;
    if v_type not in ('amount', 'percent') then
      return jsonb_build_object('ok', false, 'error', 'discount_type', 'message', 'Loại giảm giá không hợp lệ.');
    end if;
    if v_type = 'percent' and (v_value < 1 or v_value > 100) then
      return jsonb_build_object('ok', false, 'error', 'value', 'message', 'Giá trị giảm theo phần trăm phải từ 1 đến 100.');
    end if;
    if v_type = 'amount' and (v_value < 1000 or v_value > 10000000) then
      return jsonb_build_object('ok', false, 'error', 'value', 'message', 'Số tiền giảm phải từ 1.000đ đến 10.000.000đ.');
    end if;
    if v_max is not null and (v_max < 1 or v_max > 100000) then
      return jsonb_build_object('ok', false, 'error', 'max_uses', 'message', 'Số lượt sử dụng tối đa phải từ 1 đến 100.000 (hoặc để trống = không giới hạn).');
    end if;
    if v_expires is not null and v_expires <= now() then
      return jsonb_build_object('ok', false, 'error', 'expires_at', 'message', 'Hạn sử dụng phải ở tương lai.');
    end if;
    insert into public.checklive_gift_codes (code, discount_type, value, max_uses, note, expires_at, created_by)
    values (v_code, v_type, v_value, v_max, nullif(v_note, ''), v_expires, v_uid);
    return jsonb_build_object('ok', true, 'code', v_code, 'discount_type', v_type, 'value', v_value, 'max_uses', v_max,
      'note', coalesce(v_note, ''),
      'expires_at', case when v_expires is not null then floor(extract(epoch from v_expires)) else null end);
  elsif v_action = 'toggle' then
    if v_code = '' then
      return jsonb_build_object('ok', false, 'error', 'code');
    end if;
    update public.checklive_gift_codes
       set active = coalesce(p_active, not active), updated_at = now()
     where code = v_code
     returning active into v_active;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
    return jsonb_build_object('ok', true, 'code', v_code, 'active', v_active);
  elsif v_action = 'delete' then
    if v_code = '' then
      return jsonb_build_object('ok', false, 'error', 'code');
    end if;
    delete from public.checklive_gift_codes where code = v_code;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
    return jsonb_build_object('ok', true, 'code', v_code, 'deleted', true);
  end if;
  return jsonb_build_object('ok', false, 'error', 'action');
end;
$$;
revoke all on function public.checklive_admin_gift(text, text, text, text, integer, integer, double precision, text, boolean) from public, anon, authenticated;
grant execute on function public.checklive_admin_gift(text, text, text, text, integer, integer, double precision, text, boolean) to service_role;

-- N2) Banner quảng cáo mã quà tặng trên web (admin bật/tắt) ---------------------
alter table public.checklive_gift_codes add column if not exists banner_enabled boolean not null default false;
alter table public.checklive_gift_codes add column if not exists banner_text text;

create or replace function public.checklive_admin_gift_banner(
  p_admin_uid text,
  p_code text,
  p_enabled boolean default true,
  p_text text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_admin_uid, ''));
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_enabled boolean := coalesce(p_enabled, true);
  v_text_in text := left(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), 300);
  v_admin text;
  v_locked boolean := false;
  v_type text;
  v_value int;
  v_note text;
  v_expires timestamptz;
  v_banner text;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  select coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false) into v_locked;
  if v_admin = '' or v_uid <> v_admin or v_locked then
    return jsonb_build_object('ok', false, 'error', 'admin');
  end if;
  if v_code = '' then
    return jsonb_build_object('ok', false, 'error', 'code');
  end if;
  select discount_type, value, note, expires_at into v_type, v_value, v_note, v_expires
    from public.checklive_gift_codes where code = v_code;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_text_in = '' then
    v_banner := '🎁 Mã quà tặng ' || v_code || ': giảm ' ||
      case when lower(coalesce(v_type, 'amount')) = 'percent'
           then (coalesce(v_value, 0)::text || '%')
           else (replace(to_char(coalesce(v_value, 0), 'FM999,999,999'), ',', '.') || 'đ')
      end ||
      ' khi thanh toán VietQR' ||
      case when v_expires is not null
           then (' · hạn ' || to_char(v_expires at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY'))
           else '' end ||
      case when coalesce(btrim(v_note), '') <> '' then (' · ' || left(btrim(v_note), 120)) else '' end ||
      '.';
  else
    v_banner := v_text_in;
  end if;
  if v_enabled then
    update public.checklive_gift_codes
       set banner_enabled = false, updated_at = now()
     where banner_enabled = true and code <> v_code;
  end if;
  update public.checklive_gift_codes
     set banner_enabled = v_enabled,
         banner_text = nullif(left(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), 300), ''),
         updated_at = now()
   where code = v_code;
  return jsonb_build_object('ok', true, 'code', v_code, 'banner_enabled', v_enabled,
    'banner_text', case when v_enabled then v_banner else '' end);
end;
$$;
revoke all on function public.checklive_admin_gift_banner(text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.checklive_admin_gift_banner(text, text, boolean, text) to service_role;

-- Trả banner mã quà tặng đang bật cho trang web (chỉ mã còn hiệu lực)
create or replace function public.checklive_gift_banner()
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object('ok', true, 'banners', coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb))
  from (
    select g.code, g.discount_type, g.value,
           coalesce(nullif(btrim(g.banner_text), ''),
             '🎁 Mã quà tặng ' || g.code || ': giảm ' ||
             case when lower(coalesce(g.discount_type, 'amount')) = 'percent'
                  then (coalesce(g.value, 0)::text || '%')
                  else (replace(to_char(coalesce(g.value, 0), 'FM999,999,999'), ',', '.') || 'đ')
             end ||
             ' khi thanh toán VietQR' ||
             case when g.expires_at is not null
                  then (' · hạn ' || to_char(g.expires_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY'))
                  else '' end || '.'
           ) as text,
           case when g.expires_at is not null then floor(extract(epoch from g.expires_at)) else null end as expires_at,
           g.created_at
      from public.checklive_gift_codes g
     where coalesce(g.banner_enabled, false) = true
       and coalesce(g.active, true) = true
       and (g.expires_at is null or g.expires_at > now())
       and (g.max_uses is null or g.used_count < g.max_uses)
     order by g.created_at desc
     limit 3
  ) x;
$$;
revoke all on function public.checklive_gift_banner() from public, anon, authenticated;
grant execute on function public.checklive_gift_banner() to service_role;
-- O) Báo cáo chuyển trạng thái LIVE ↔ DIE (chỉ đếm lần đổi trạng thái thật) ------
create or replace function public.checklive_transition_report(p_uid text, p_query text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_uid, ''));
  v_q text := lower(btrim(coalesce(p_query, '')));
  v_admin text;
  v_is_admin boolean := false;
  v_targets jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_daily jsonb := '[]'::jsonb;
  v_total int := 0;
  v_l2d int := 0;
  v_d2l int := 0;
  v_target_count int := 0;
  v_event_count int := 0;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  v_is_admin := (v_admin <> '' and v_uid = v_admin and not coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false));
  -- 1) Tổng số lần chuyển trạng thái THẬT giữa LIVE và DIE (bỏ pending / chưa rõ / lỗi / lần đầu)
  with filtered as (
    select lower(h.status) as status, lower(h.prev_status) as prev_status, h.changed_at,
           coalesce(nullif(btrim(t.display_name), ''), nullif(btrim(h.display_name), ''), t.handle, h.url) as name,
           coalesce(t.label, '') as label,
           coalesce(nullif(t.platform, ''), 'facebook') as platform,
           coalesce(t.handle, '') as handle,
           h.url as url
      from public.checklive_status_history h
      join public.checklive_targets t on t.url = h.url
     where lower(coalesce(h.status, '')) in ('live', 'die')
       and lower(coalesce(h.prev_status, '')) in ('live', 'die')
       and lower(h.status) <> lower(h.prev_status)
       and (t.owner_uid = v_uid or v_is_admin)
  ), f as (
    select * from filtered
     where v_q = ''
        or position(v_q in lower(coalesce(name, '') || ' ' || coalesce(label, '') || ' ' || coalesce(handle, '') || ' ' || coalesce(url, ''))) > 0
  )
  select count(*)::int,
         (count(*) filter (where status = 'die' and prev_status = 'live'))::int,
         (count(*) filter (where status = 'live' and prev_status = 'die'))::int,
         count(distinct url)::int
    into v_event_count, v_l2d, v_d2l, v_target_count
    from f;
  v_total := v_event_count;

  -- 2) Tổng hợp theo từng nick
  with filtered as (
    select lower(h.status) as status, lower(h.prev_status) as prev_status, h.changed_at,
           coalesce(nullif(btrim(t.display_name), ''), nullif(btrim(h.display_name), ''), t.handle, h.url) as name,
           coalesce(t.label, '') as label,
           coalesce(nullif(t.platform, ''), 'facebook') as platform,
           coalesce(t.handle, '') as handle,
           h.url as url
      from public.checklive_status_history h
      join public.checklive_targets t on t.url = h.url
     where lower(coalesce(h.status, '')) in ('live', 'die')
       and lower(coalesce(h.prev_status, '')) in ('live', 'die')
       and lower(h.status) <> lower(h.prev_status)
       and (t.owner_uid = v_uid or v_is_admin)
  ), f as (
    select * from filtered
     where v_q = ''
        or position(v_q in lower(coalesce(name, '') || ' ' || coalesce(label, '') || ' ' || coalesce(handle, '') || ' ' || coalesce(url, ''))) > 0
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.total desc, x.last_changed_at desc), '[]'::jsonb) into v_targets
    from (
      select f.url, max(f.name) as name, max(f.label) as label, max(f.platform) as platform, max(f.handle) as handle,
             (count(*) filter (where f.status = 'die' and f.prev_status = 'live'))::int as live_to_die,
             (count(*) filter (where f.status = 'live' and f.prev_status = 'die'))::int as die_to_live,
             count(*)::int as total,
             max(f.changed_at) as last_changed_at
        from f
       group by f.url
       order by total desc, last_changed_at desc
       limit 100
    ) x;

  -- 3) Danh sách lần chuyển gần đây (nick / thời gian / trạng thái)
  with filtered as (
    select lower(h.status) as status, lower(h.prev_status) as prev_status, h.changed_at,
           coalesce(nullif(btrim(t.display_name), ''), nullif(btrim(h.display_name), ''), t.handle, h.url) as name,
           coalesce(t.label, '') as label,
           coalesce(nullif(t.platform, ''), 'facebook') as platform,
           coalesce(t.handle, '') as handle,
           h.url as url
      from public.checklive_status_history h
      join public.checklive_targets t on t.url = h.url
     where lower(coalesce(h.status, '')) in ('live', 'die')
       and lower(coalesce(h.prev_status, '')) in ('live', 'die')
       and lower(h.status) <> lower(h.prev_status)
       and (t.owner_uid = v_uid or v_is_admin)
  ), f as (
    select * from filtered
     where v_q = ''
        or position(v_q in lower(coalesce(name, '') || ' ' || coalesce(label, '') || ' ' || coalesce(handle, '') || ' ' || coalesce(url, ''))) > 0
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'url', x.url, 'name', x.name, 'label', x.label, 'platform', x.platform, 'handle', x.handle,
      'prev_status', x.prev_status, 'status', x.status, 'changed_at', x.changed_at) order by x.changed_at desc), '[]'::jsonb)
    into v_events
    from (
      select url, name, label, platform, handle, prev_status, status, changed_at
        from f
       order by changed_at desc
       limit 100
    ) x;

  -- 4) Số lần chuyển theo 14 ngày gần nhất
  with filtered as (
    select lower(h.status) as status, lower(h.prev_status) as prev_status, h.changed_at,
           coalesce(nullif(btrim(t.display_name), ''), nullif(btrim(h.display_name), ''), t.handle, h.url) as name,
           coalesce(t.label, '') as label,
           coalesce(nullif(t.platform, ''), 'facebook') as platform,
           coalesce(t.handle, '') as handle,
           h.url as url
      from public.checklive_status_history h
      join public.checklive_targets t on t.url = h.url
     where lower(coalesce(h.status, '')) in ('live', 'die')
       and lower(coalesce(h.prev_status, '')) in ('live', 'die')
       and lower(h.status) <> lower(h.prev_status)
       and (t.owner_uid = v_uid or v_is_admin)
  ), f as (
    select * from filtered
     where v_q = ''
        or position(v_q in lower(coalesce(name, '') || ' ' || coalesce(label, '') || ' ' || coalesce(handle, '') || ' ' || coalesce(url, ''))) > 0
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'date', to_char(d.day, 'YYYY-MM-DD'), 'day', to_char(d.day, 'DD/MM'),
      'live_to_die', coalesce(c.l2d, 0), 'die_to_live', coalesce(c.d2l, 0), 'total', coalesce(c.total, 0)) order by d.day), '[]'::jsonb)
    into v_daily
    from generate_series((current_date - 13)::timestamp, current_date::timestamp, interval '1 day') d(day)
    left join (
      select (to_timestamp(changed_at) at time zone 'Asia/Ho_Chi_Minh')::date as day,
             (count(*) filter (where status = 'die' and prev_status = 'live'))::int as l2d,
             (count(*) filter (where status = 'live' and prev_status = 'die'))::int as d2l,
             count(*)::int as total
        from f
       where changed_at is not null
       group by 1
    ) c on c.day = d.day::date;

  return jsonb_build_object('ok', true, 'total', v_total, 'live_to_die', v_l2d, 'die_to_live', v_d2l,
    'target_count', v_target_count, 'event_count', v_event_count,
    'targets', v_targets, 'events', v_events, 'daily', v_daily, 'query', coalesce(p_query, ''));
end;
$$;
revoke all on function public.checklive_transition_report(text, text) from public, anon, authenticated;
grant execute on function public.checklive_transition_report(text, text) to service_role;

-- P) Góp ý chung + báo lỗi trạng thái nick --------------------------------------
create or replace function public.checklive_feedback_submit(
  p_uid text,
  p_kind text default 'feedback',
  p_url text default null,
  p_message text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_uid, ''));
  v_kind text := case when lower(btrim(coalesce(p_kind, ''))) in ('error', 'status_error', 'baoloi', 'report_error') then 'error' else 'feedback' end;
  v_url text := btrim(coalesce(p_url, ''));
  v_msg text := left(btrim(regexp_replace(coalesce(p_message, ''), '\s+', ' ', 'g')), 1500);
  v_owner text;
  v_name text;
  v_status text;
  v_fb_uid text;
  v_handle text;
  v_target_uid text := '';
  v_id bigint;
  v_admin text;
  v_token text;
  v_sender text;
  v_text text;
  v_recent int := 0;
  v_gap boolean := false;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  if length(v_msg) < 3 then
    return jsonb_build_object('ok', false, 'error', 'message', 'message', 'Nội dung quá ngắn — vui lòng nhập ít nhất 3 ký tự.');
  end if;
  if v_url <> '' then
    select owner_uid, display_name, status, fb_uid, handle into v_owner, v_name, v_status, v_fb_uid, v_handle
      from public.checklive_targets where url = v_url;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'target', 'message', 'Không tìm thấy nick này trong danh sách theo dõi.');
    end if;
    select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
    if coalesce(v_owner, '') <> v_uid and not (v_admin <> '' and v_uid = v_admin) then
      return jsonb_build_object('ok', false, 'error', 'target', 'message', 'Không tìm thấy nick này trong danh sách theo dõi.');
    end if;
    v_target_uid := coalesce(nullif(btrim(v_fb_uid), ''), nullif(btrim(v_handle), ''), '');
  end if;
  select count(*) into v_recent from public.checklive_feedback where uid = v_uid and created_at > now() - interval '10 minutes';
  if v_recent >= 10 then
    return jsonb_build_object('ok', false, 'error', 'rate', 'message', 'Bạn gửi hơi nhanh — vui lòng thử lại sau ít phút.');
  end if;
  select exists(select 1 from public.checklive_feedback where uid = v_uid and created_at > now() - interval '5 seconds') into v_gap;
  if v_gap then
    return jsonb_build_object('ok', false, 'error', 'rate', 'message', 'Bạn gửi hơi nhanh — vui lòng thử lại sau vài giây.');
  end if;
  insert into public.checklive_feedback (uid, kind, url, message, target_name, target_status, target_uid)
  values (v_uid, v_kind, nullif(v_url, ''), v_msg, nullif(v_name, ''), nullif(v_status, ''), nullif(v_target_uid, ''))
  returning id into v_id;
  -- Báo ngay cho admin qua Telegram (không làm lỗi thao tác gửi nếu bot chưa cấu hình)
  begin
    select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
    select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_bot_token'), '')) into v_token;
    select btrim(coalesce((select name from public.checklive_subscribers where channel = 'telegram' and uid = v_uid limit 1), '')) into v_sender;
    if v_admin ~ '^-?[0-9]{3,30}$' and v_token <> '' then
      v_text := '📩 CheckLive — ' || case when v_kind = 'error' then 'BÁO LỖI TRẠNG THÁI' else 'GÓP Ý MỚI' end || E'\n'
        || '👤 UID: ' || v_uid || case when v_sender <> '' then (' (' || v_sender || ')') else '' end || E'\n'
        || case when v_url <> '' then ('🔗 Nick: ' || coalesce(v_name, '') || ' — ' || v_url || E'\n') else '' end
        || case when v_status is not null then ('📌 Trạng thái hiện tại: ' || v_status || E'\n') else '' end
        || '💬 ' || v_msg || E'\n'
        || '🕒 ' || to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS DD/MM/YYYY') || ' (giờ VN)';
      perform net.http_post(
        url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
        body := jsonb_build_object('chat_id', v_admin, 'text', v_text, 'disable_web_page_preview', true),
        headers := jsonb_build_object('Content-Type', 'application/json'),
        timeout_milliseconds := 5000
      );
    end if;
  exception when others then null;
  end;
  return jsonb_build_object('ok', true, 'id', v_id, 'kind', v_kind);
end;
$$;
revoke all on function public.checklive_feedback_submit(text, text, text, text) from public, anon, authenticated;
grant execute on function public.checklive_feedback_submit(text, text, text, text) to service_role;

create or replace function public.checklive_admin_feedback(
  p_admin_uid text,
  p_action text default 'list',
  p_id bigint default null,
  p_status text default null,
  p_note text default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_admin_uid, ''));
  v_action text := lower(btrim(coalesce(p_action, 'list')));
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_note text := left(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), 500);
  v_admin text;
  v_locked boolean := false;
  v_items jsonb := '[]'::jsonb;
  v_counts jsonb := '{}'::jsonb;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  select coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false) into v_locked;
  if v_admin = '' or v_uid <> v_admin or v_locked then
    return jsonb_build_object('ok', false, 'error', 'admin');
  end if;
  if v_action = 'list' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) into v_items
      from (
        select f.id, f.uid,
          coalesce((select s.name from public.checklive_subscribers s
                     where s.channel = 'telegram' and s.uid = f.uid limit 1), '') as sender_name,
          f.kind, coalesce(f.url, '') as url, f.message,
          coalesce(f.target_name, '') as target_name, coalesce(f.target_status, '') as target_status,
          coalesce(f.target_uid, '') as target_uid,
          f.status, coalesce(f.admin_note, '') as admin_note,
          floor(extract(epoch from f.created_at)) as created_at
        from public.checklive_feedback f
        order by f.created_at desc
        limit 200
      ) x;
    select jsonb_build_object(
      'new', count(*) filter (where status = 'new'),
      'read', count(*) filter (where status = 'read'),
      'resolved', count(*) filter (where status = 'resolved'),
      'total', count(*)
    ) into v_counts from public.checklive_feedback;
    return jsonb_build_object('ok', true, 'items', v_items, 'counts', v_counts);
  elsif v_action = 'set_status' then
    if p_id is null then
      return jsonb_build_object('ok', false, 'error', 'id');
    end if;
    if v_status not in ('new', 'read', 'resolved') then
      return jsonb_build_object('ok', false, 'error', 'status');
    end if;
    update public.checklive_feedback
       set status = v_status, admin_note = coalesce(nullif(v_note, ''), admin_note), updated_at = now()
     where id = p_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
    return jsonb_build_object('ok', true, 'id', p_id, 'status', v_status);
  elsif v_action = 'delete' then
    if p_id is null then
      return jsonb_build_object('ok', false, 'error', 'id');
    end if;
    delete from public.checklive_feedback where id = p_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found');
    end if;
    return jsonb_build_object('ok', true, 'id', p_id, 'deleted', true);
  end if;
  return jsonb_build_object('ok', false, 'error', 'action');
end;
$$;
revoke all on function public.checklive_admin_feedback(text, text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.checklive_admin_feedback(text, text, bigint, text, text) to service_role;

-- Q) Báo cáo quản trị (bổ sung số góp ý mới, mã quà tặng, nhãn/tích xanh trong danh sách nick)
create or replace function public.checklive_admin_stats(p_uid text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_uid, ''));
  v_admin text;
  v_locked boolean := false;
  v_rev_today bigint := 0;
  v_rev_month bigint := 0;
  v_rev_total bigint := 0;
  v_orders_today int := 0;
  v_orders_month int := 0;
  v_orders_total int := 0;
  v_days jsonb := '[]'::jsonb;
  v_recent jsonb := '[]'::jsonb;
  v_refs jsonb := '[]'::jsonb;
  v_status jsonb := '{}'::jsonb;
  v_users jsonb := '[]'::jsonb;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  select coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false) into v_locked;
  if v_admin = '' or v_uid <> v_admin or v_locked then
    return jsonb_build_object('ok', false, 'error', 'admin');
  end if;
  select coalesce(sum(amount), 0)::bigint,
         count(*) filter (where (paid_at at time zone 'Asia/Ho_Chi_Minh')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date),
         count(*) filter (where date_trunc('month', paid_at at time zone 'Asia/Ho_Chi_Minh') = date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')),
         count(*),
         coalesce(sum(amount) filter (where (paid_at at time zone 'Asia/Ho_Chi_Minh')::date = (now() at time zone 'Asia/Ho_Chi_Minh')::date), 0)::bigint,
         coalesce(sum(amount) filter (where date_trunc('month', paid_at at time zone 'Asia/Ho_Chi_Minh') = date_trunc('month', now() at time zone 'Asia/Ho_Chi_Minh')), 0)::bigint
    into v_rev_total, v_orders_today, v_orders_month, v_orders_total, v_rev_today, v_rev_month
    from public.checklive_payments
   where status = 'paid' and paid_at is not null;
  select coalesce(jsonb_agg(jsonb_build_object('day', to_char(d.day, 'DD/MM'), 'date', to_char(d.day, 'YYYY-MM-DD'), 'amount', coalesce(p.amount, 0), 'orders', coalesce(p.orders, 0)) order by d.day), '[]'::jsonb)
    into v_days
    from generate_series((current_date - 13)::timestamp, current_date::timestamp, interval '1 day') d(day)
    left join (
      select (paid_at at time zone 'Asia/Ho_Chi_Minh')::date as day, sum(amount)::bigint as amount, count(*)::int as orders
      from public.checklive_payments where status = 'paid' and paid_at is not null
      group by 1
    ) p on p.day = d.day::date;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.paid_at desc), '[]'::jsonb) into v_recent
    from (
      select code, uid, amount, days, floor(extract(epoch from paid_at)) as paid_at,
             coalesce(referral_code, '') as referral_code, coalesce(referral_reward, 0) as referral_reward,
             coalesce(gift_code, '') as gift_code, coalesce(discount_amount, 0) as discount_amount
      from public.checklive_payments where status = 'paid' and paid_at is not null
      order by paid_at desc limit 20
    ) x;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.reward desc), '[]'::jsonb) into v_refs
    from (
      select uid, sum(amount)::bigint as reward, count(*)::int as tx_count, count(distinct from_uid)::int as referred_count
      from public.checklive_wallet_tx where kind = 'referral'
      group by uid order by reward desc limit 10
    ) x;
  select jsonb_build_object(
    'targets_total', (select count(*) from public.checklive_targets),
    'targets_live', (select count(*) from public.checklive_targets where status = 'live' and not paused),
    'targets_die', (select count(*) from public.checklive_targets where status = 'die' and not paused),
    'targets_pending', (select count(*) from public.checklive_targets where status not in ('live', 'die') and not paused),
    'targets_paused', (select count(*) from public.checklive_targets where paused),
    'targets_error', (select count(*) from public.checklive_targets where last_outcome = 'error' or consecutive_errors > 0),
    'members_total', (select count(*) from public.checklive_members),
    'members_paid', (select count(*) from public.checklive_members where paid_until > now()),
    'members_trial', (select count(*) from public.checklive_members where trial_ends_at > now() and coalesce(paid_until, now() - interval '1 second') <= now()),
    'wallet_total', coalesce((select sum(wallet_balance) from public.checklive_members), 0),
    'feedback_new', (select count(*) from public.checklive_feedback where status = 'new'),
    'feedback_total', (select count(*) from public.checklive_feedback),
    'gift_codes_active', (select count(*) from public.checklive_gift_codes where active and (expires_at is null or expires_at > now())),
    'recent_errors', coalesce((
      select jsonb_agg(to_jsonb(e) order by e.checked_at desc)
      from (
        select url, display_name, last_detail, last_checked_at as checked_at
        from public.checklive_targets
        where last_outcome = 'error' or consecutive_errors > 0
        order by last_checked_at desc nulls last limit 10
      ) e
    ), '[]'::jsonb)
  ) into v_status;
  -- Danh sách từng tài khoản Telegram (tên + UID Telegram), số nick/UID đang theo dõi và chi tiết từng UID
  select coalesce(jsonb_agg(to_jsonb(u) order by u.target_count desc, u.telegram_uid), '[]'::jsonb) into v_users
    from (
      with all_uids as (
        select distinct btrim(coalesce(owner_uid, '')) as uid
          from public.checklive_targets
         where btrim(coalesce(owner_uid, '')) ~ '^-?[0-9]{3,30}$'
        union
        select uid from public.checklive_members where uid ~ '^-?[0-9]{3,30}$'
        union
        select uid from public.checklive_subscribers where channel = 'telegram' and uid ~ '^-?[0-9]{3,30}$'
      )
      select a.uid as telegram_uid,
        coalesce(nullif(btrim(s.name), ''), nullif(btrim(m.name), ''), case when a.uid = v_admin then 'Admin' else '' end) as name,
        (a.uid = v_admin) as is_admin,
        coalesce(m.locked, false) as locked,
        case
          when a.uid = v_admin then 'admin'
          when coalesce(m.locked, false) then 'locked'
          when m.paid_until is not null and m.paid_until > now() then 'paid'
          when m.trial_ends_at is not null and m.trial_ends_at > now()
               and coalesce(m.paid_until, now() - interval '1 second') <= now() then 'trial'
          else 'expired'
        end as access,
        case when a.uid = v_admin then null when m.paid_until is not null then floor(extract(epoch from m.paid_until)) else null end as paid_until,
        count(t.url)::int as target_count,
        count(distinct coalesce(nullif(btrim(t.fb_uid), ''), nullif(btrim(t.handle), '')))::int as uid_count,
        coalesce(jsonb_agg(jsonb_build_object(
          'uid', coalesce(nullif(btrim(t.fb_uid), ''), t.handle),
          'handle', t.handle,
          'name', t.display_name,
          'platform', coalesce(nullif(t.platform, ''), 'facebook'),
          'status', t.status,
          'url', t.url,
          'paused', t.paused,
          'note', t.note,
          'label', t.label,
          'is_verified', coalesce(t.is_verified, false)
        ) order by t.created_at nulls last, t.url) filter (where t.url is not null), '[]'::jsonb) as targets
      from all_uids a
      left join public.checklive_members m on m.uid = a.uid
      left join lateral (
        select s.name from public.checklive_subscribers s
         where s.channel = 'telegram' and s.uid = a.uid
         order by s.id desc nulls last limit 1
      ) s on true
      left join public.checklive_targets t on btrim(coalesce(t.owner_uid, '')) = a.uid
      group by a.uid, s.name, m.name, m.paid_until, m.trial_ends_at, m.locked
    ) u;
  return jsonb_build_object('ok', true,
    'revenue', jsonb_build_object('today', v_rev_today, 'month', v_rev_month, 'total', v_rev_total,
      'orders_today', v_orders_today, 'orders_month', v_orders_month, 'orders_total', v_orders_total),
    'daily', v_days, 'recent', v_recent, 'top_refs', v_refs, 'status', v_status, 'users', v_users);
end;
$$;
revoke all on function public.checklive_admin_stats(text) from public, anon, authenticated;
grant execute on function public.checklive_admin_stats(text) to service_role;

-- R) Nhắc sắp hết hạn: gói trả phí nhắc trước 1 ngày; dùng thử nhắc trước 3 giờ / 1 giờ
create or replace function public.checklive_due_reminders()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_admin text;
  v_site text;
  v_rows jsonb := '[]'::jsonb;
  v_kind text;
  v_title text;
  v_body text;
  v_period timestamptz;
  r record;
begin
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  select btrim(coalesce((select value from public.checklive_settings where key = 'site_url'), '')) into v_site;
  if v_site = '' or v_site ~* 'chonanhnhanh[.]vn' or v_site ~* 'vercel[.]app' then
    v_site := 'https://checklive.online';
  end if;
  for r in
    select uid, trial_ends_at, paid_until
      from public.checklive_members
     where (paid_until is not null and paid_until > now() and paid_until <= now() + interval '1 day')
        or (coalesce(paid_until, now() - interval '1 second') <= now()
            and trial_ends_at is not null and trial_ends_at > now() and trial_ends_at <= now() + interval '3 hours')
  loop
    if r.uid !~ '^-?[0-9]{3,30}$' or r.uid = v_admin then
      continue;
    end if;
    v_kind := null;
    v_title := '';
    v_body := '';
    v_period := null;
    if r.paid_until is not null and r.paid_until > now() then
      if r.paid_until <= now() + interval '1 day' then
        v_kind := 'paid_1d';
        v_title := '⏳ Gói CheckLive sắp hết hạn — còn dưới 1 ngày';
        v_body := 'Gói sử dụng của bạn hết hạn lúc ' || to_char(r.paid_until at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS DD/MM/YYYY') || ' (giờ VN). Gia hạn trên CheckLive để không gián đoạn theo dõi và nhận cảnh báo.';
        v_period := r.paid_until;
      end if;
    elsif r.trial_ends_at is not null and r.trial_ends_at > now() then
      if r.trial_ends_at <= now() + interval '1 hour' then
        v_kind := 'trial_1h';
        v_title := '🎁 Dùng thử CheckLive còn dưới 1 giờ';
        v_body := 'Thời gian dùng thử miễn phí của bạn kết thúc lúc ' || to_char(r.trial_ends_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS DD/MM/YYYY') || ' (giờ VN). Gia hạn trên CheckLive để tiếp tục xem và nhận cảnh báo.';
        v_period := r.trial_ends_at;
      elsif r.trial_ends_at <= now() + interval '3 hours' then
        v_kind := 'trial_3h';
        v_title := '🎁 Dùng thử CheckLive còn dưới 3 giờ';
        v_body := 'Thời gian dùng thử miễn phí của bạn kết thúc lúc ' || to_char(r.trial_ends_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI:SS DD/MM/YYYY') || ' (giờ VN). Gia hạn trên CheckLive để tiếp tục sử dụng.';
        v_period := r.trial_ends_at;
      end if;
    end if;
    if v_kind is null or v_period is null then
      continue;
    end if;
    insert into public.checklive_reminder_log (uid, kind, period_end)
    values (r.uid, v_kind, v_period)
    on conflict (uid, kind, period_end) do nothing;
    if found then
      v_rows := v_rows || jsonb_build_array(jsonb_build_object(
        'uid', r.uid,
        'kind', v_kind,
        'title', v_title,
        'body', v_body,
        'url', rtrim(v_site, '/') || '/?paid=1',
        'telegram_enabled', coalesce((select notify_enabled from public.checklive_subscribers where channel = 'telegram' and uid = r.uid), true)
      ));
    end if;
  end loop;
  return v_rows;
end;
$$;
revoke all on function public.checklive_due_reminders() from public, anon, authenticated;
grant execute on function public.checklive_due_reminders() to service_role;

-- Chuyển Markdown cơ bản sang HTML cho Telegram (escape HTML trước cho an toàn)
create or replace function public.checklive_md_to_html(p_text text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          replace(replace(replace(coalesce(p_text, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'),
          '`([^`\n]+)`', '<code>\1</code>', 'g'
        ),
        '\[([^\]]+)\]\((https?://[^)\s]+)\)', '<a href="\2">\1</a>', 'g'
      ),
      '\*\*([^*\n]+)\*\*', '<b>\1</b>', 'g'
    ),
    '__([^_\n]+)__', '<b>\1</b>', 'g'
  );
$$;
revoke all on function public.checklive_md_to_html(text) from public, anon, authenticated;
grant execute on function public.checklive_md_to_html(text) to service_role;

-- Gửi thông báo Telegram thủ công từ admin tới nhiều UID (hỗ trợ Markdown + ảnh kèm theo)
drop function if exists public.checklive_admin_broadcast(text, text, text);
-- Chia văn bản Markdown dài thành nhiều phần nhỏ (giữ nguyên dòng) để gửi nhiều tin Telegram
create or replace function public.checklive_split_markdown(p_text text, p_max integer default 2800)
returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_text text := coalesce(p_text, '');
  v_max int := greatest(500, least(coalesce(p_max, 2800), 3800));
  v_out jsonb := '[]'::jsonb;
  v_cur text := '';
  v_line text;
  v_piece text;
begin
  if length(v_text) <= v_max then
    return jsonb_build_array(v_text);
  end if;
  for v_line in select x from unnest(string_to_array(v_text, E'\n')) as x
  loop
    v_piece := v_line;
    while length(v_piece) > v_max loop
      if v_cur <> '' then
        v_out := v_out || jsonb_build_array(v_cur);
        v_cur := '';
      end if;
      v_out := v_out || jsonb_build_array(left(v_piece, v_max));
      v_piece := substr(v_piece, v_max + 1);
    end loop;
    if v_cur = '' then
      v_cur := v_piece;
    elsif length(v_cur) + 1 + length(v_piece) <= v_max then
      v_cur := v_cur || E'\n' || v_piece;
    else
      v_out := v_out || jsonb_build_array(v_cur);
      v_cur := v_piece;
    end if;
  end loop;
  if v_cur <> '' or jsonb_array_length(v_out) = 0 then
    v_out := v_out || jsonb_build_array(v_cur);
  end if;
  return v_out;
end;
$$;
revoke all on function public.checklive_split_markdown(text, integer) from public, anon, authenticated;
grant execute on function public.checklive_split_markdown(text, integer) to service_role;

-- Gửi thông báo Telegram thủ công từ admin tới nhiều UID (Markdown, chữ dài tự chia phần, tối đa 10 ảnh)
drop function if exists public.checklive_admin_broadcast(text, text, text);
drop function if exists public.checklive_admin_broadcast(text, text, text, text);
create or replace function public.checklive_admin_broadcast(p_admin_uid text, p_uids text, p_message text, p_photo_url text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_uid text := btrim(coalesce(p_admin_uid, ''));
  v_admin text;
  v_token text;
  v_locked boolean := false;
  v_msg text := left(btrim(coalesce(p_message, '')), 12000);
  v_html text;
  v_md_chunks jsonb := '[]'::jsonb;
  v_html_chunks jsonb := '[]'::jsonb;
  v_photo text := left(btrim(coalesce(p_photo_url, '')), 6000);
  v_photos text[] := '{}';
  v_p text;
  v_media jsonb;
  v_single_short boolean := false;
  v_chunk text;
  v_item text;
  v_seen text[] := '{}';
  v_invalid text[] := '{}';
  v_sent int := 0;
begin
  if v_uid !~ '^-?[0-9]{3,30}$' then
    return jsonb_build_object('ok', false, 'error', 'uid');
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_chat_id'), '')) into v_admin;
  select coalesce((
    select case when btrim(coalesce(value, '0')) ~ '^[0-9]+$'
                then btrim(value)::bigint > floor(extract(epoch from now()))
                else false end
      from public.checklive_settings where key = 'admin_lock_until'
  ), false) into v_locked;
  if v_admin = '' or v_uid <> v_admin or v_locked then
    return jsonb_build_object('ok', false, 'error', 'admin');
  end if;
  if v_msg = '' then
    return jsonb_build_object('ok', false, 'error', 'message');
  end if;
  -- Danh sách ảnh: mỗi dòng một link http(s) hoặc file_id Telegram (tối đa 10 ảnh)
  if v_photo <> '' then
    for v_p in select btrim(x) from regexp_split_to_table(v_photo, E'[\r\n]+') as x
    loop
      if v_p = '' then
        continue;
      end if;
      if not (v_p ~* '^https?://[^\s]+$' or v_p ~ '^[A-Za-z0-9_\-+/=:.~]{10,600}$') then
        return jsonb_build_object('ok', false, 'error', 'photo_url', 'message', 'Ảnh phải là link http(s) công khai hoặc ảnh đã tải lên Telegram.');
      end if;
      if coalesce(array_length(v_photos, 1), 0) < 10 then
        v_photos := array_append(v_photos, v_p);
      end if;
    end loop;
  end if;
  select btrim(coalesce((select value from public.checklive_settings where key = 'telegram_bot_token'), '')) into v_token;
  if v_token = '' then
    return jsonb_build_object('ok', false, 'error', 'no_bot');
  end if;
  -- Chia chữ dài thành từng phần (mỗi phần ~2800 ký tự Markdown) rồi chuyển từng phần sang HTML
  v_md_chunks := public.checklive_split_markdown(v_msg, 2800);
  select coalesce(jsonb_agg(public.checklive_md_to_html(x)), '[]'::jsonb) into v_html_chunks
    from jsonb_array_elements_text(v_md_chunks) as x;
  v_single_short := (jsonb_array_length(v_html_chunks) = 1 and length(v_html_chunks ->> 0) <= 1024);
  for v_item in
    select x from regexp_split_to_table(regexp_replace(coalesce(p_uids, ''), '[^0-9-]+', ' ', 'g'), '\s+') as x
  loop
    v_item := btrim(v_item);
    if v_item = '' then
      continue;
    end if;
    if v_item !~ '^-?[0-9]{3,30}$' then
      if array_length(v_invalid, 1) is null or not (v_item = any(v_invalid)) then
        v_invalid := array_append(v_invalid, v_item);
      end if;
      continue;
    end if;
    if v_item = any(v_seen) then
      continue;
    end if;
    if array_length(v_seen, 1) >= 500 then
      return jsonb_build_object('ok', false, 'error', 'too_many', 'sent', v_sent, 'invalid', to_jsonb(v_invalid));
    end if;
    v_seen := array_append(v_seen, v_item);
    if coalesce(array_length(v_photos, 1), 0) = 1 then
      if v_single_short then
        perform net.http_post(
          url := 'https://api.telegram.org/bot' || v_token || '/sendPhoto',
          body := jsonb_build_object('chat_id', v_item, 'photo', v_photos[1], 'caption', v_html_chunks ->> 0, 'parse_mode', 'HTML'),
          headers := jsonb_build_object('Content-Type', 'application/json'),
          timeout_milliseconds := 5000
        );
      else
        perform net.http_post(
          url := 'https://api.telegram.org/bot' || v_token || '/sendPhoto',
          body := jsonb_build_object('chat_id', v_item, 'photo', v_photos[1]),
          headers := jsonb_build_object('Content-Type', 'application/json'),
          timeout_milliseconds := 5000
        );
        for v_chunk in select jsonb_array_elements_text(v_html_chunks)
        loop
          perform net.http_post(
            url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
            body := jsonb_build_object('chat_id', v_item, 'text', v_chunk, 'parse_mode', 'HTML', 'disable_web_page_preview', true),
            headers := jsonb_build_object('Content-Type', 'application/json'),
            timeout_milliseconds := 5000
          );
        end loop;
      end if;
    elsif coalesce(array_length(v_photos, 1), 0) >= 2 then
      if v_single_short then
        select jsonb_agg(case when t.ord = 1
                              then jsonb_build_object('type', 'photo', 'media', t.ph, 'caption', v_html_chunks ->> 0, 'parse_mode', 'HTML')
                              else jsonb_build_object('type', 'photo', 'media', t.ph) end order by t.ord)
          into v_media
          from unnest(v_photos) with ordinality as t(ph, ord);
      else
        select jsonb_agg(jsonb_build_object('type', 'photo', 'media', t.ph) order by t.ord)
          into v_media
          from unnest(v_photos) with ordinality as t(ph, ord);
      end if;
      perform net.http_post(
        url := 'https://api.telegram.org/bot' || v_token || '/sendMediaGroup',
        body := jsonb_build_object('chat_id', v_item, 'media', v_media),
        headers := jsonb_build_object('Content-Type', 'application/json'),
        timeout_milliseconds := 5000
      );
      if not v_single_short then
        for v_chunk in select jsonb_array_elements_text(v_html_chunks)
        loop
          perform net.http_post(
            url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
            body := jsonb_build_object('chat_id', v_item, 'text', v_chunk, 'parse_mode', 'HTML', 'disable_web_page_preview', true),
            headers := jsonb_build_object('Content-Type', 'application/json'),
            timeout_milliseconds := 5000
          );
        end loop;
      end if;
    else
      for v_chunk in select jsonb_array_elements_text(v_html_chunks)
      loop
        perform net.http_post(
          url := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
          body := jsonb_build_object('chat_id', v_item, 'text', v_chunk, 'parse_mode', 'HTML', 'disable_web_page_preview', true),
          headers := jsonb_build_object('Content-Type', 'application/json'),
          timeout_milliseconds := 5000
        );
      end loop;
    end if;
    v_sent := v_sent + 1;
  end loop;
  return jsonb_build_object('ok', true, 'sent', v_sent, 'total', array_length(v_seen, 1),
    'uids', to_jsonb(v_seen), 'invalid', to_jsonb(v_invalid),
    'photos', coalesce(array_length(v_photos, 1), 0), 'chunks', jsonb_array_length(v_html_chunks),
    'photo', coalesce(array_length(v_photos, 1), 0) > 0);
end;
$$;
revoke all on function public.checklive_admin_broadcast(text, text, text, text) from public, anon, authenticated;
grant execute on function public.checklive_admin_broadcast(text, text, text, text) to service_role;

notify pgrst, 'reload schema';

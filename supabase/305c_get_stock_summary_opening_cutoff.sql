-- 305c: get_stock_summary — fix two reasons the Stock page disagreed with the dashboard.
--
-- 1. Dispatches dated BEFORE a plant's opening-balance cutoff were still being
--    subtracted from stock built on that opening balance. The opening balance is a
--    physical count, so anything dispatched before it is already out. (MEPCO's
--    2,380 back-keyed 2025/2026 dispatches were being subtracted a second time.)
--    Only POs built on an opening ALLOCATION use the cutoff; POs on the older
--    cumulative opening_produced convention (FIEDMC) still subtract all dispatches.
--    Letter-level balances still use every dispatch (a letter's history is complete).
--    PO-level "dispatched" now means "dispatched since opening" for allocation POs,
--    so Produced - Dispatched = In Stock on every PO card.
-- 2. Production entered but never assigned to a PO (no production_allocations row)
--    never appeared anywhere on the Stock page. It now lands in the plant's system
--    "Unallocated" PO (net of breakage), so it is visible and counted.
--
-- Cutoff = created_at::date of the plant's latest opening_balances row, the same
-- rule get_plant_kpis uses for the dashboard, so both pages agree by construction.

create or replace function public.get_stock_summary(p_plant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cutoff      date := current_date - 14;
  v_open_cutoff date;
  v_result      jsonb;
begin

  select ob.created_at::date into v_open_cutoff
  from opening_balances ob
  where ob.plant_id = p_plant_id
  order by ob.created_at desc
  limit 1;
  v_open_cutoff := coalesce(v_open_cutoff, date '1900-01-01');

  with

  opening as (
    select
      oa.po_id,
      coalesce(oa.qty_31,    0) as qty_31,
      coalesce(oa.qty_36,    0) as qty_36,
      coalesce(oa.qty_40,    0) as qty_40,
      coalesce(oa.qty_45,    0) as qty_45,
      coalesce(oa.qty_meter, 0) as qty_meter
    from opening_stock_allocations oa
    join purchase_orders po on po.id = oa.po_id
    where po.plant_id = p_plant_id
  ),

  opening_pos as (
    select o.po_id
    from opening o
    group by o.po_id
    having sum(o.qty_31 + o.qty_36 + o.qty_40 + o.qty_45 + o.qty_meter) > 0
  ),

  prod as (
    select
      pa.po_id,
      coalesce(sum(pa.qty_31),    0) as qty_31,
      coalesce(sum(pa.qty_36),    0) as qty_36,
      coalesce(sum(pa.qty_40),    0) as qty_40,
      coalesce(sum(pa.qty_45),    0) as qty_45,
      coalesce(sum(pa.qty_meter), 0) as qty_meter
    from production_allocations pa
    join purchase_orders po on po.id = pa.po_id
    where po.plant_id = p_plant_id
    group by pa.po_id
  ),

  recent_prod as (
    select
      pa.po_id,
      coalesce(sum(pa.qty_31 + pa.qty_36 + pa.qty_40 + pa.qty_45 + pa.qty_meter), 0)::numeric / 14 as avg_daily_rate
    from production_allocations pa
    join production_entries pe on pe.id = pa.production_entry_id
    join purchase_orders po on po.id = pa.po_id
    where po.plant_id = p_plant_id
      and pe.entry_date >= v_cutoff
    group by pa.po_id
  ),

  -- Production since the opening cutoff that was never assigned to a PO
  plant_prod as (
    select
      coalesce(sum(pe.qty_31),    0) as q31,
      coalesce(sum(pe.qty_36),    0) as q36,
      coalesce(sum(pe.qty_40),    0) as q40,
      coalesce(sum(pe.qty_45),    0) as q45,
      coalesce(sum(pe.qty_meter), 0) as qm
    from production_entries pe
    where pe.plant_id = p_plant_id and pe.entry_date >= v_open_cutoff
  ),
  plant_alloc as (
    select
      coalesce(sum(pa.qty_31),    0) as q31,
      coalesce(sum(pa.qty_36),    0) as q36,
      coalesce(sum(pa.qty_40),    0) as q40,
      coalesce(sum(pa.qty_45),    0) as q45,
      coalesce(sum(pa.qty_meter), 0) as qm
    from production_allocations pa
    join production_entries pe on pe.id = pa.production_entry_id
    where pe.plant_id = p_plant_id and pe.entry_date >= v_open_cutoff
  ),
  plant_brk as (
    select
      coalesce(sum(be.qty_31), 0) as q31,
      coalesce(sum(be.qty_36), 0) as q36,
      coalesce(sum(be.qty_45), 0) as q45
    from breakage_entries be
    where be.plant_id = p_plant_id and be.entry_date >= v_open_cutoff
  ),
  unalloc as (
    select
      greatest(0, pp.q31 - pal.q31 - pb.q31) as u31,
      greatest(0, pp.q36 - pal.q36 - pb.q36) as u36,
      greatest(0, pp.q40 - pal.q40)          as u40,
      greatest(0, pp.q45 - pal.q45 - pb.q45) as u45,
      greatest(0, pp.qm  - pal.qm)           as um
    from plant_prod pp, plant_alloc pal, plant_brk pb
  ),

  letter_dispatch as (
    select
      al.id                                                                                  as letter_id,
      al.po_id,
      al.contractor_id,
      al.letter_number,
      al.issue_date,
      al.expiry_date,
      al.issued_by,
      al.notes,
      al.closed_at,
      al.closed_by,
      (op.po_id is not null)                                                                 as po_uses_opening,
      coalesce(al.qty_31,    0)                                                              as qty_31,
      coalesce(al.qty_36,    0)                                                              as qty_36,
      coalesce(al.qty_40,    0)                                                              as qty_40,
      coalesce(al.qty_45,    0)                                                              as qty_45,
      coalesce(al.qty_meter, 0)                                                              as qty_meter,
      coalesce(al.opening_dispatched_31,    0) + coalesce(sum(dr.qty_31),    0)             as dispatched_31,
      coalesce(al.opening_dispatched_36,    0) + coalesce(sum(dr.qty_36),    0)             as dispatched_36,
      coalesce(al.opening_dispatched_40,    0) + coalesce(sum(dr.qty_40),    0)             as dispatched_40,
      coalesce(al.opening_dispatched_45,    0) + coalesce(sum(dr.qty_45),    0)             as dispatched_45,
      coalesce(al.opening_dispatched_meter, 0) + coalesce(sum(dr.qty_meter), 0)             as dispatched_meter,
      coalesce(sum(dr.qty_31)    filter (where dr.dispatch_date >= v_open_cutoff), 0)        as post_31,
      coalesce(sum(dr.qty_36)    filter (where dr.dispatch_date >= v_open_cutoff), 0)        as post_36,
      coalesce(sum(dr.qty_40)    filter (where dr.dispatch_date >= v_open_cutoff), 0)        as post_40,
      coalesce(sum(dr.qty_45)    filter (where dr.dispatch_date >= v_open_cutoff), 0)        as post_45,
      coalesce(sum(dr.qty_meter) filter (where dr.dispatch_date >= v_open_cutoff), 0)        as post_meter,
      c.name                                                                                 as contractor_name,
      c.contact_phone                                                                        as contractor_phone
    from authority_letters al
    join purchase_orders po  on po.id  = al.po_id
    join contractors      c  on c.id   = al.contractor_id
    left join opening_pos op on op.po_id = al.po_id
    left join dispatch_records dr on dr.authority_letter_id = al.id
    where po.plant_id = p_plant_id
    group by al.id, c.name, c.contact_phone, op.po_id
  ),

  letter_summary as (
    select
      ld.*,
      greatest(0, ld.qty_31    - ld.dispatched_31)    as remaining_31,
      greatest(0, ld.qty_36    - ld.dispatched_36)    as remaining_36,
      greatest(0, ld.qty_40    - ld.dispatched_40)    as remaining_40,
      greatest(0, ld.qty_45    - ld.dispatched_45)    as remaining_45,
      greatest(0, ld.qty_meter - ld.dispatched_meter) as remaining_meter,
      case when ld.po_uses_opening then ld.post_31    else ld.dispatched_31    end as stock_disp_31,
      case when ld.po_uses_opening then ld.post_36    else ld.dispatched_36    end as stock_disp_36,
      case when ld.po_uses_opening then ld.post_40    else ld.dispatched_40    end as stock_disp_40,
      case when ld.po_uses_opening then ld.post_45    else ld.dispatched_45    end as stock_disp_45,
      case when ld.po_uses_opening then ld.post_meter else ld.dispatched_meter end as stock_disp_meter
    from letter_dispatch ld
  ),

  contractor_agg as (
    select
      ls.po_id,
      ls.contractor_id,
      ls.contractor_name,
      ls.contractor_phone,
      coalesce(sum(ls.qty_31),          0) as total_authorized_31,
      coalesce(sum(ls.qty_36),          0) as total_authorized_36,
      coalesce(sum(ls.qty_40),          0) as total_authorized_40,
      coalesce(sum(ls.qty_45),          0) as total_authorized_45,
      coalesce(sum(ls.qty_meter),       0) as total_authorized_meter,
      coalesce(sum(ls.dispatched_31),   0) as total_dispatched_31,
      coalesce(sum(ls.dispatched_36),   0) as total_dispatched_36,
      coalesce(sum(ls.dispatched_40),   0) as total_dispatched_40,
      coalesce(sum(ls.dispatched_45),   0) as total_dispatched_45,
      coalesce(sum(ls.dispatched_meter),0) as total_dispatched_meter,
      coalesce(sum(ls.stock_disp_31),   0) as total_stock_disp_31,
      coalesce(sum(ls.stock_disp_36),   0) as total_stock_disp_36,
      coalesce(sum(ls.stock_disp_40),   0) as total_stock_disp_40,
      coalesce(sum(ls.stock_disp_45),   0) as total_stock_disp_45,
      coalesce(sum(ls.stock_disp_meter),0) as total_stock_disp_meter,
      coalesce(sum(ls.remaining_31),    0) as total_remaining_31,
      coalesce(sum(ls.remaining_36),    0) as total_remaining_36,
      coalesce(sum(ls.remaining_40),    0) as total_remaining_40,
      coalesce(sum(ls.remaining_45),    0) as total_remaining_45,
      coalesce(sum(ls.remaining_meter), 0) as total_remaining_meter,
      jsonb_agg(
        jsonb_build_object(
          'id',            ls.letter_id,
          'po_id',         ls.po_id,
          'contractor_id', ls.contractor_id,
          'contractor_name', ls.contractor_name,
          'contractor_phone', ls.contractor_phone,
          'letter_number', ls.letter_number,
          'issue_date',    ls.issue_date,
          'expiry_date',   ls.expiry_date,
          'issued_by',     ls.issued_by,
          'notes',         ls.notes,
          'closed_at',     ls.closed_at,
          'closed_by',     ls.closed_by,
          'qty_31',        ls.qty_31,
          'qty_36',        ls.qty_36,
          'qty_40',        ls.qty_40,
          'qty_45',        ls.qty_45,
          'qty_meter',     ls.qty_meter,
          'dispatched_31', ls.dispatched_31,
          'dispatched_36', ls.dispatched_36,
          'dispatched_40', ls.dispatched_40,
          'dispatched_45', ls.dispatched_45,
          'dispatched_meter', ls.dispatched_meter,
          'remaining_31',  ls.remaining_31,
          'remaining_36',  ls.remaining_36,
          'remaining_40',  ls.remaining_40,
          'remaining_45',  ls.remaining_45,
          'remaining_meter', ls.remaining_meter
        )
        order by ls.issue_date desc
      ) as letters
    from letter_summary ls
    group by ls.po_id, ls.contractor_id, ls.contractor_name, ls.contractor_phone
  ),

  po_dispatch as (
    select
      po_id,
      coalesce(sum(total_stock_disp_31),    0) as dispatched_31,
      coalesce(sum(total_stock_disp_36),    0) as dispatched_36,
      coalesce(sum(total_stock_disp_40),    0) as dispatched_40,
      coalesce(sum(total_stock_disp_45),    0) as dispatched_45,
      coalesce(sum(total_stock_disp_meter), 0) as dispatched_meter,
      jsonb_agg(
        jsonb_build_object(
          'contractor_id',          ca.contractor_id,
          'contractor_name',        ca.contractor_name,
          'contractor_phone',       ca.contractor_phone,
          'total_authorized_31',    ca.total_authorized_31,
          'total_authorized_36',    ca.total_authorized_36,
          'total_authorized_40',    ca.total_authorized_40,
          'total_authorized_45',    ca.total_authorized_45,
          'total_authorized_meter', ca.total_authorized_meter,
          'total_dispatched_31',    ca.total_dispatched_31,
          'total_dispatched_36',    ca.total_dispatched_36,
          'total_dispatched_40',    ca.total_dispatched_40,
          'total_dispatched_45',    ca.total_dispatched_45,
          'total_dispatched_meter', ca.total_dispatched_meter,
          'total_remaining_31',     ca.total_remaining_31,
          'total_remaining_36',     ca.total_remaining_36,
          'total_remaining_40',     ca.total_remaining_40,
          'total_remaining_45',     ca.total_remaining_45,
          'total_remaining_meter',  ca.total_remaining_meter,
          'letters',                ca.letters
        )
      ) as contractors
    from contractor_agg ca
    group by ca.po_id
  ),

  po_summary as (
    select
      po.id,
      po.plant_id,
      po.plant_name,
      po.customer_name,
      po.po_number,
      po.po_label,
      po.status,
      po.is_system_unallocated,
      po.start_date,
      po.notes,
      po.variance_pct,
      coalesce(po.ordered_31,    0) as ordered_31,
      coalesce(po.ordered_36,    0) as ordered_36,
      coalesce(po.ordered_40,    0) as ordered_40,
      coalesce(po.ordered_45,    0) as ordered_45,
      coalesce(po.ordered_meter, 0) as ordered_meter,

      coalesce(p.qty_31,    0) + case when (coalesce(o.qty_31,0)+coalesce(o.qty_36,0)+coalesce(o.qty_40,0)+coalesce(o.qty_45,0)+coalesce(o.qty_meter,0)) > 0
                                      then coalesce(o.qty_31,    0) else coalesce(po.opening_produced_31,    0) end
                          + case when po.is_system_unallocated then ua.u31 else 0 end as produced_31,
      coalesce(p.qty_36,    0) + case when (coalesce(o.qty_31,0)+coalesce(o.qty_36,0)+coalesce(o.qty_40,0)+coalesce(o.qty_45,0)+coalesce(o.qty_meter,0)) > 0
                                      then coalesce(o.qty_36,    0) else coalesce(po.opening_produced_36,    0) end
                          + case when po.is_system_unallocated then ua.u36 else 0 end as produced_36,
      coalesce(p.qty_40,    0) + case when (coalesce(o.qty_31,0)+coalesce(o.qty_36,0)+coalesce(o.qty_40,0)+coalesce(o.qty_45,0)+coalesce(o.qty_meter,0)) > 0
                                      then coalesce(o.qty_40,    0) else coalesce(po.opening_produced_40,    0) end
                          + case when po.is_system_unallocated then ua.u40 else 0 end as produced_40,
      coalesce(p.qty_45,    0) + case when (coalesce(o.qty_31,0)+coalesce(o.qty_36,0)+coalesce(o.qty_40,0)+coalesce(o.qty_45,0)+coalesce(o.qty_meter,0)) > 0
                                      then coalesce(o.qty_45,    0) else coalesce(po.opening_produced_45,    0) end
                          + case when po.is_system_unallocated then ua.u45 else 0 end as produced_45,
      coalesce(p.qty_meter, 0) + case when (coalesce(o.qty_31,0)+coalesce(o.qty_36,0)+coalesce(o.qty_40,0)+coalesce(o.qty_45,0)+coalesce(o.qty_meter,0)) > 0
                                      then coalesce(o.qty_meter, 0) else coalesce(po.opening_produced_meter, 0) end
                          + case when po.is_system_unallocated then ua.um else 0 end as produced_meter,

      coalesce(pd.dispatched_31,    0) as dispatched_31,
      coalesce(pd.dispatched_36,    0) as dispatched_36,
      coalesce(pd.dispatched_40,    0) as dispatched_40,
      coalesce(pd.dispatched_45,    0) as dispatched_45,
      coalesce(pd.dispatched_meter, 0) as dispatched_meter,

      coalesce(rp.avg_daily_rate, 0)   as avg_daily_rate,
      coalesce(pd.contractors, '[]'::jsonb) as contractors
    from purchase_orders po
    cross join unalloc ua
    left join opening      o  on o.po_id  = po.id
    left join prod         p  on p.po_id  = po.id
    left join recent_prod  rp on rp.po_id = po.id
    left join po_dispatch  pd on pd.po_id = po.id
    where po.plant_id = p_plant_id
  )

  select jsonb_agg(
    jsonb_build_object(
      'po', jsonb_build_object(
        'id',                   ps.id,
        'plant_id',             ps.plant_id,
        'plant_name',           ps.plant_name,
        'customer_name',        ps.customer_name,
        'po_number',            ps.po_number,
        'po_label',             ps.po_label,
        'ordered_31',           ps.ordered_31,
        'ordered_36',           ps.ordered_36,
        'ordered_40',           ps.ordered_40,
        'ordered_45',           ps.ordered_45,
        'ordered_meter',        ps.ordered_meter,
        'variance_pct',         ps.variance_pct,
        'status',               ps.status,
        'is_system_unallocated',ps.is_system_unallocated,
        'start_date',           ps.start_date,
        'notes',                ps.notes,
        'produced_31',          ps.produced_31,
        'produced_36',          ps.produced_36,
        'produced_40',          ps.produced_40,
        'produced_45',          ps.produced_45,
        'produced_meter',       ps.produced_meter,
        'dispatched_31',        ps.dispatched_31,
        'dispatched_36',        ps.dispatched_36,
        'dispatched_40',        ps.dispatched_40,
        'dispatched_45',        ps.dispatched_45,
        'dispatched_meter',     ps.dispatched_meter,
        'in_stock_31',          greatest(0, ps.produced_31    - ps.dispatched_31),
        'in_stock_36',          greatest(0, ps.produced_36    - ps.dispatched_36),
        'in_stock_40',          greatest(0, ps.produced_40    - ps.dispatched_40),
        'in_stock_45',          greatest(0, ps.produced_45    - ps.dispatched_45),
        'in_stock_meter',       greatest(0, ps.produced_meter - ps.dispatched_meter),
        'fulfillment_pct',
          case when (ps.ordered_31 + ps.ordered_36 + ps.ordered_40 + ps.ordered_45 + ps.ordered_meter) > 0
               then round(
                 (ps.produced_31 + ps.produced_36 + ps.produced_40 + ps.produced_45 + ps.produced_meter)::numeric * 100
                 / (ps.ordered_31 + ps.ordered_36 + ps.ordered_40 + ps.ordered_45 + ps.ordered_meter)
               )
               else null
          end,
        'daily_rate',           round(ps.avg_daily_rate),
        'estimated_completion_date',
          case
            when ps.status = 'Active'
              and not ps.is_system_unallocated
              and ps.avg_daily_rate > 0
              and (ps.ordered_31 + ps.ordered_36 + ps.ordered_40 + ps.ordered_45 + ps.ordered_meter)
                > (ps.produced_31 + ps.produced_36 + ps.produced_40 + ps.produced_45 + ps.produced_meter)
            then (current_date + ceil(
                   ((ps.ordered_31 + ps.ordered_36 + ps.ordered_40 + ps.ordered_45 + ps.ordered_meter)
                    - (ps.produced_31 + ps.produced_36 + ps.produced_40 + ps.produced_45 + ps.produced_meter))::numeric
                   / ps.avg_daily_rate
                 )::int)::text
            else null
          end
      ),
      'contractors', ps.contractors
    )
    order by ps.is_system_unallocated asc, ps.status asc, ps.customer_name asc
  )
  into v_result
  from po_summary ps;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

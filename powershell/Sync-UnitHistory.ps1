#Requires -Version 5.1
<#
============================================================
 LWH COMPANION - UNIT HISTORY SYNC (standalone)

 Copies every inbound and outbound event for the listed
 customers from birdsEye.dbo.vWeb_WHSE_Transactions into
 Supabase public.cust_unit_events, with each event's Bill-To
 Ref and the load's shipper / consignee / carrier from
 FreightBillHeader (ProNumber = INV_Receipt).

 Unlike the 60-day transaction pull, Supabase keeps these
 forever, so the inventory apps can show a unit's whole life:
 arrived + inbound Bill-To Ref + shipper, shipped + outbound
 Bill-To Ref + consignee.

 Normal run: last 7 days (re-sent and updated, so late scans
 and corrections are picked up). Safe to run as often as you
 like. First run or catch-up: -Days 3650 (or -Backfill).

   Sync-UnitHistory.ps1
   Sync-UnitHistory.ps1 -Days 30
   Sync-UnitHistory.ps1 -Backfill
   Sync-UnitHistory.ps1 -Customers "CFMOTO,NISSAN" -Days 7

 Does NOT touch the hourly inventory pipeline.
============================================================
#>
param(
    [string]$Customers = "CFMOTO,CARGR",   # CARGR (Carswell-OEI) added 2026-12-18
    [int]$Days = 7,
    [switch]$Backfill
)

$ErrorActionPreference = "Stop"

$SqlServer  = "APP02"
$Database   = "birdsEye"
$ConfigPath = "C:\LWHCompanion\config.json"
$LogFile    = "C:\LWHCompanion\UnitHistory\unit_history.log"
$BatchSize  = 2000
# Supabase refuses secret keys from browser-like clients, and PowerShell's default
# User-Agent says "Mozilla", so always send our own (same as SyncSupabase.ps1).
$UserAgent  = "LWHCompanionUnitHistory/1.0"

if ($Backfill) { $Days = 3650 }

function Write-Log {
    param([Parameter(Mandatory = $true)][string]$Message)
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | $Message"
    Write-Host $line
    try { Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8 } catch { }
}

function Get-Text {
    param([object]$Value)
    if ($null -eq $Value -or $Value -is [System.DBNull]) { return $null }
    $t = ([string]$Value).Trim()
    if ($t -eq "") { return $null }
    return $t
}

try {
    $list = @($Customers -split "[,; ]+" | Where-Object { $_ -match "^[A-Za-z0-9_-]{2,20}$" } | ForEach-Object { $_.ToUpper() })
    if (-not $list.Count) { throw "No valid customer codes in -Customers." }
    Write-Log "Unit history sync started: $($list -join ', '), last $Days days."

    if (-not (Test-Path -LiteralPath $ConfigPath)) { throw "Configuration file not found: $ConfigPath" }
    $config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    $supabaseUrl    = ([string]$config.supabaseUrl).Trim().TrimEnd('/')
    $supabaseSecret = ([string]$config.supabaseSecret).Trim()
    if ([string]::IsNullOrWhiteSpace($supabaseUrl))    { throw "supabaseUrl is missing from config.json." }
    if ([string]::IsNullOrWhiteSpace($supabaseSecret)) { throw "supabaseSecret is missing from config.json." }
    $headers = @{ "apikey" = $supabaseSecret }
    if ($supabaseSecret -like "eyJ*") { $headers["Authorization"] = "Bearer $supabaseSecret" }

    # customer codes are checked above (letters, digits, - and _ only), so they are safe to put in the IN list
    $inList = ($list | ForEach-Object { "'" + $_ + "'" }) -join ","

    $query = @"
SET NOCOUNT ON;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
DECLARE @Start DATE = DATEADD(DAY, -$Days, CAST(GETDATE() AS DATE));

WITH tx AS (
    SELECT
        UPPER(LTRIM(RTRIM(t.SubCustNm)))                          AS customer,
        CAST(t.ControlNumber AS bigint)                            AS lwh_id,
        CASE WHEN t.MadeFrom IS NULL THEN 'Inbound' ELSE 'Outbound' END AS event_type,
        CONVERT(DATE, t.DeliveredInfo)                             AS event_date,
        TRY_CAST(t.MadeFrom AS bigint)                             AS made_from,
        NULLIF(LTRIM(RTRIM(t.Comments)), '')                       AS customer_id,
        TRY_CAST(t.INV_Receipt AS bigint)                          AS inv_receipt,
        t.INV_Receipt                                              AS pro,
        NULLIF(LTRIM(RTRIM(t.BillToRefNum)), '')                   AS bill_to_ref,
        NULLIF(LTRIM(RTRIM(t.ItemNm)), '')                         AS item_number,
        NULLIF(LTRIM(RTRIM(t.Description1)), '')                   AS item_description,
        NULLIF(LTRIM(RTRIM(t.LotNum)), '')                         AS lot_number,
        NULLIF(LTRIM(RTRIM(t.Unique2)), '')                        AS unique2,
        NULLIF(LTRIM(RTRIM(t.Location)), '')                       AS location,
        t.Qty                                                      AS qty
    FROM birdsEye.dbo.vWeb_WHSE_Transactions AS t
    WHERE UPPER(LTRIM(RTRIM(t.SubCustNm))) IN ($inList)
      AND t.DeliveredInfo >= @Start
      AND t.ControlNumber IS NOT NULL
),
one AS (   -- one row per pallet + direction + day (several scans the same day collapse)
    SELECT customer, lwh_id, event_type, event_date,
           MAX(made_from) made_from, MAX(customer_id) customer_id, MAX(inv_receipt) inv_receipt, MAX(pro) pro,
           MAX(bill_to_ref) bill_to_ref, MAX(item_number) item_number, MAX(item_description) item_description,
           MAX(lot_number) lot_number, MAX(unique2) unique2, MAX(location) location, SUM(qty) qty
    FROM tx
    GROUP BY customer, lwh_id, event_type, event_date
),
fbh AS (
    SELECT x.ProNumber, x.shipper, x.consignee, x.carrier
    FROM (
        SELECT FBH.ProNumber,
               NULLIF(LTRIM(RTRIM(FBH.ShipperName)), '') AS shipper,
               NULLIF(LTRIM(RTRIM(FBH.ConName)), '')     AS consignee,
               NULLIF(LTRIM(RTRIM(FBH.CarrierName)), '') AS carrier,
               ROW_NUMBER() OVER (PARTITION BY FBH.ProNumber
                   ORDER BY CASE WHEN FBH.DeliveredDate IS NOT NULL THEN 1 ELSE 2 END,
                            COALESCE(FBH.DeliveredDate, FBH.DesiredDeliveryDate, FBH.PickupApptDate, FBH.OrderDate) DESC) AS rn
        FROM birdsEye.dbo.FreightBillHeader AS FBH
        WHERE FBH.ProNumber IN (SELECT DISTINCT pro FROM one WHERE pro IS NOT NULL)
    ) AS x
    WHERE x.rn = 1
)
SELECT one.customer, one.lwh_id, one.event_type, one.event_date, one.made_from, one.customer_id, one.inv_receipt,
       one.bill_to_ref, fbh.shipper, fbh.consignee, fbh.carrier, one.item_number, one.item_description,
       one.lot_number, one.unique2, one.qty, one.location
FROM one
LEFT JOIN fbh ON fbh.ProNumber = one.pro
ORDER BY one.event_date, one.lwh_id;
"@

    # ---------- read from birdseye ----------
    $conn = New-Object System.Data.SqlClient.SqlConnection
    $conn.ConnectionString = "Server=$SqlServer;Database=$Database;Integrated Security=True;TrustServerCertificate=True;Application Name=LWH Companion Unit History;"
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = $query
    $cmd.CommandTimeout = 900
    $table = New-Object System.Data.DataTable
    $conn.Open()
    try {
        $reader = $cmd.ExecuteReader()
        $table.Load($reader)
        $reader.Close()
    }
    finally { $conn.Close() }
    Write-Log "Events read from birdseye: $($table.Rows.Count)"

    # ---------- upsert into Supabase in batches ----------
    $sent = 0
    $batch = New-Object System.Collections.Generic.List[object]
    $flush = {
        if ($batch.Count -eq 0) { return }
        $body = @{ p_rows = $batch } | ConvertTo-Json -Depth 5 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
        $null = Invoke-RestMethod -Method Post -Uri "$supabaseUrl/rest/v1/rpc/cust_unit_events_upsert" `
            -Headers $headers -UserAgent $UserAgent -ContentType "application/json; charset=utf-8" -Body $bytes
        $script:sent += $batch.Count
        Write-Log "Sent $($script:sent) of $($table.Rows.Count)"
        $batch.Clear()
    }
    foreach ($r in $table.Rows) {
        $batch.Add([ordered]@{
            customer         = Get-Text $r["customer"]
            lwh_id           = [long]$r["lwh_id"]
            event_type       = [string]$r["event_type"]
            event_date       = ([datetime]$r["event_date"]).ToString("yyyy-MM-dd")
            made_from        = Get-Text $r["made_from"]
            customer_id      = Get-Text $r["customer_id"]
            inv_receipt      = Get-Text $r["inv_receipt"]
            bill_to_ref      = Get-Text $r["bill_to_ref"]
            shipper          = Get-Text $r["shipper"]
            consignee        = Get-Text $r["consignee"]
            carrier          = Get-Text $r["carrier"]
            item_number      = Get-Text $r["item_number"]
            item_description = Get-Text $r["item_description"]
            lot_number       = Get-Text $r["lot_number"]
            unique2          = Get-Text $r["unique2"]
            qty              = Get-Text $r["qty"]
            location         = Get-Text $r["location"]
        })
        if ($batch.Count -ge $BatchSize) { & $flush }
    }
    & $flush

    foreach ($c in $list) {
        $n = @($table.Rows | Where-Object { $_["customer"] -eq $c }).Count
        $mark = @{ p_customer = $c; p_rows = $n } | ConvertTo-Json -Compress
        $null = Invoke-RestMethod -Method Post -Uri "$supabaseUrl/rest/v1/rpc/cust_unit_events_mark" `
            -Headers $headers -UserAgent $UserAgent -ContentType "application/json" -Body $mark
    }

    Write-Log "Unit history sync finished. Events sent: $sent"
    exit 0
}
catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}

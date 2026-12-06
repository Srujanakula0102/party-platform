# Party Platform MVP

A bilingual ASP.NET Core and React application for account management, geographic permissions, and single-head village validation. The pilot uses fictional records and a local PostgreSQL instance.

## Run the pilot on Windows

Use the .NET 10 SDK, Node.js 24, and PostgreSQL 17. The existing development configuration uses PostgreSQL port **55439**, API port **5180**, and the URL printed by Vite for the browser.

1. Start the existing PostgreSQL instance and connect in pgAdmin. If it has stopped, the project command is:

   ```powershell
   & 'C:\Program Files\PostgreSQL\17\bin\pg_ctl.exe' -D 'D:\party-platform\.local\postgres\data' -l 'D:\party-platform\.local\postgres\postgres.log' -o '-h 127.0.0.1 -p 55439' -w start
   ```

   For a fresh machine, create the project-local instance once with `initdb.exe -D <data-folder> -U platform_local -W --auth=scram-sha-256 --encoding=UTF8 --locale=C`, then start it on port 55439 and create an empty `party_platform` database in pgAdmin. For the existing workspace, reuse the current database.

2. Open the server project in Visual Studio. Under **Manage User Secrets**, set **ConnectionStrings → Platform** to the connection string for your local database, including the database password. The local connection uses host 127.0.0.1, port 55439, database party_platform, and username platform_local.

3. Stop any running API. In Visual Studio **Package Manager Console**, select **server** and apply the migrations:

   ```powershell
   Update-Database -Args '--environment Development'
   ```

   The project references the Visual Studio EF Core tools. The SingleVillageHead migration retires Village President accounts and starts any active village validation with blank answers. The import and historic submissions remain stored, and finalized villages keep their published totals. For a future schema change, update the models, create and review the migration, then apply it.

4. If this database has zero Admin accounts, run the one-time setup command in Visual Studio's terminal. Enter a disposable test phone and password. The temporary password expires in 24 hours. New temporary and permanent passwords require at least eight characters for every role in both development and production.

   ```powershell
   dotnet run --project "D:\party-platform\server\server.csproj" --launch-profile server -- bootstrap-admin
   ```

   If the Admin already exists and the password has expired, use `recover-admin` in place of `bootstrap-admin` in that command. This local operator step replaces the password for an existing enabled Admin, revokes active sessions, and records the recovery in the audit log.

5. Select the **server** profile in Visual Studio and press **F5**. In a PowerShell window in the web folder, start Vite:

   ```powershell
   npm.cmd ci
   npm.cmd run dev
   ```

   Open the Local URL Vite prints. If dependencies are already installed, you can go straight to `npm.cmd run dev`. Vite sends API calls to the address in the server launch profile.

## Run one village through validation

1. Sign in as the test Admin and choose a new password when prompted.
2. Under **Administration → Areas**, create a district, a mandal in that district, and a village in that mandal.
3. Under **Accounts**, create one enabled Village Head for the village. Optionally create a Mandal Head and add a scheme before importing. The import snapshots the active scheme IDs for its household questions.
4. Open **Villages**, select the village, and download the English or Telugu Excel template. Add fictional voters, using the same house number for two rows to see household grouping. Upload, preview, and confirm the workbook.
5. Click **Start validation**. Sign in as the Village Head. Under each voter, choose a party status and enter their household's scheme answers. In the full list, No scheme is selected by default and saving records No for any untouched scheme. Use **View unanswered** to complete missing choices.
6. As the Village Head, choose **Submit and finalize**, then confirm. This locks the submission and publishes the village totals. The Admin and scoped leaders can see those totals immediately.
7. To test geographic access, move the village to a different mandal. The former Mandal Head loses access on the next request.

For later corrections, the assigned Village Head opens **Edit finalized voter answers**, changes a voter’s party status or the household’s schemes, ticks the confirmation box, and enters their current password to save. The original submission stays in the database and the village remains finalized. A successful save updates the published answers and records the change in the audit log. Other authorized roles can reopen **View finalized voter answers** to see the latest results.

## Admin village progress and personalization

The Admin opens on **Village progress**. The status cards and area filters narrow the village list, and each village link opens its workspace. **Personalization** sets the party name and optional logo shown on sign-in and across role workspaces. Apply the `PartyBrandPersonalization` migration before running these screens against an existing database.

## Party Chief dashboard

Sign in as the Party Chief to open the combined dashboard. Results update when you change a location, scheme, age, gender, party status, or finalized-date filter. Use the Village filter to see single-village charts. Dates are interpreted in India Standard Time.

Click a village in Village results to open its people page. Search by name or house number on the overview or within a village. Results appear as you type, and the overview search starts after two characters. Each page shows up to 30 people. People appear after import, while the charts use finalized results.

The charts include finalized villages in the selected area and date range. A scheme filter counts voters in households with a confirmed Yes for that scheme. No scheme matches households with recorded No answers for all configured schemes. A household counts once even when several of its voters match. Age and gender values absent from the import appear as Not recorded.

## Test-mode outreach

Apply the database migrations through Visual Studio Package Manager Console with `Update-Database`. The `SimulatedCallQueue` migration adds the queue and the voice-call permission field.

The Village Head can enter an optional mobile number under each voter’s answers and save the page. After finalization, open **Edit voter phone numbers** to record permission for voice calls on that number, then select **Save phone details**. Changing the number clears its previous permission. Phone numbers are stored in `+91` format.

The Party Chief selects dashboard filters and opens **Phone Calls**. The preview includes matching finalized voters. The batch uses valid phone numbers with recorded permission and counts shared numbers once. Attach an MP3 or WAV recording up to 10 MB, select **Bulk Calls**, then confirm **Simulate calls**. The server saves the batch, a recording fingerprint, and one queue job per eligible number. A worker processes the jobs and records simulated outcomes in Batch History. Test mode places zero calls.

For WhatsApp, select **WhatsApp**, enter a typed message, select **Preview bulk message**, then confirm **Simulate messages**. Both pages display the applied filters by name and preserve them on the test receipt. The WhatsApp test uses unique saved phone numbers from the matching voters. Test mode sends zero messages.

**Batch History** in the Party Chief sidebar lists the batches created by the signed-in Chief, newest first, with dates in IST. Filter by channel and select **View receipt** to see the counts and saved filters. Batches created before filter snapshots were introduced display a message that the details were unavailable.

For a separate live test in the local Development profile, right-click the `server` project in Visual Studio and open **Manage User Secrets**. Add `Twilio:AccountSid`, `Twilio:AuthToken`, and `Twilio:TestToNumber` alongside the existing database settings. Set `Twilio:FromNumber` to the non-Indian trial sender if the Twilio Console API example specifies one. Restart the backend and open **Party Chief → Phone Calls → Call with sample audio**. The backend uses the configured number and Twilio's built-in audio template, then shows the initial status and Call SID. Find the final outcome in Twilio Voice Logs.

To test your recording instead, add `Twilio:TestAudioUrl` to the same User Secrets file. Use a direct HTTPS URL that Twilio can fetch without signing in and keep it valid until the call completes. Restart and select **Call with my audio**. The backend sends a custom `<Play>` instruction to Twilio and displays the provider's error code if the trial rejects the request. A queued call confirms acceptance, while hearing your recording confirms playback. Bulk Calls and Batch History continue to use simulations.

For the same one-number test on a hosted staging site, set these variables in the web service’s **Environment** settings and restart or redeploy it.

| Variable | Value |
| --- | --- |
| `ASPNETCORE_ENVIRONMENT` | `Staging` |
| `Twilio__EnableStagingTestCalls` | `true` |
| `Twilio__AccountSid` | Your Twilio account SID |
| `Twilio__AuthToken` | Your Twilio auth token |
| `Twilio__TestToNumber` | Your own Twilio-verified Indian mobile number |
| `Twilio__FromNumber` | The caller ID assigned to that tester in the Twilio Voice Console, when shown |
| `Twilio__TestAudioUrl` | Optional direct HTTPS MP3 or WAV URL |

Sign in as the Party Chief and open **Phone Calls → Twilio test call**. The app uses the one configured destination even if a request sends another number. To exercise the voter picker, save that same number on a fictional voter in a finalized village. Keep the flag disabled when staging does not need live calls. Production has no live test-call endpoint.

## Code map

- `server/Program.cs` registers Identity, PostgreSQL, request limits, and API routes.
- `server/AuthApi.cs` verifies credentials and manages database-backed, revocable sessions. A temporary-password session can only access the password-change flow and sign out. The server checks the idle and absolute expiry on requests.
- `server/AdminApi.cs` enforces Admin-only account and geography changes and records audit events.
- `server/VillageData.cs` defines the import batches, voters, households, schemes, and validation submissions and their history.
- `server/VoterWorkbook.cs` checks and reads bounded .xlsx workbooks. Preview and confirmed import use the same validation rules.
- `server/VillageApi.cs` enforces geographic scope, finalizes the Village Head submission in one transaction and prevents edits after finalization, and exposes finalized aggregates.
- `web/src/` contains the sign-in flow, Admin forms, and village workspace.

## Verification

Build the server with `dotnet build server/server.csproj` and the web app with `npm.cmd run build` in the web folder. The end-to-end script in `tests/smoke_mvp.py` exercises all five active roles. It expects a disposable database, a freshly bootstrapped Admin with phone 9876500000, its temporary password in MVP_ADMIN_TEMP_PASSWORD, and the API serving the built web files on 127.0.0.1:5184. It creates and removes a fictional village import while testing permissions, validation, and reports.

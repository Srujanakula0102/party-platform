"""Runs only against a disposable local database with a fresh bootstrap Admin."""
from base64 import b64decode
from datetime import datetime, timedelta, timezone
import http.cookiejar
import io
import json
import os
import time
import urllib.error
import urllib.request
import wave
import xml.sax.saxutils
import zipfile


BASE = "http://127.0.0.1:5184"
TEMPORARY = "Tmp41!ab"
PERMANENT = "New42!cd"
TOO_SHORT = "Short7!"


class Client:
    def __init__(self):
        jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def send(self, path, data=None, *, status=200, file=None, recording=None, brand_form=False, logo=None, protect=True):
        headers = {}
        if data is not None or file is not None or recording is not None:
            if protect:
                headers["X-Platform-Request"] = "1"
            if brand_form:
                boundary = 'mvp-smoke-brand-boundary'
                headers['Content-Type'] = f'multipart/form-data; boundary={boundary}'
                payload = b''.join(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
                                   for key, value in data.items())
                if logo is not None:
                    payload += (f'--{boundary}\r\nContent-Disposition: form-data; name="logo"; filename="logo.png"\r\n'
                                'Content-Type: image/png\r\n\r\n').encode() + logo + b'\r\n'
                payload += f'--{boundary}--\r\n'.encode()
            elif recording is not None:
                boundary = "mvp-smoke-audio-boundary"
                headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
                payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="previewToken"\r\n\r\n{data}\r\n'
                           f'--{boundary}\r\nContent-Disposition: form-data; name="recording"; filename="test.wav"\r\n'
                           'Content-Type: audio/wav\r\n\r\n').encode()
                payload += recording + f"\r\n--{boundary}--\r\n".encode()
            elif file is None:
                headers["Content-Type"] = "application/json"
                payload = json.dumps(data).encode()
            else:
                boundary = "mvp-smoke-workbook-boundary"
                headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
                payload = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="voters.xlsx"\r\n'
                           'Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n').encode()
                payload += file + f"\r\n--{boundary}--\r\n".encode()
        else:
            payload = None
        request = urllib.request.Request(BASE + path, payload, headers)
        try:
            response = self.opener.open(request, timeout=25)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = response.read()
            assert response.status == status, f"{path}: expected {status}, got {response.status}: {body[:800]!r}"
            return json.loads(body) if body and response.headers.get_content_type() == "application/json" else body


def workbook(rows):
    content = """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"""
    package = """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""
    book = """<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Voters" sheetId="1" r:id="rId1"/></sheets></workbook>"""
    relationships = """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"""
    sheet = ['<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
    for i, row in enumerate(rows, 1):
        sheet += [f'<row r="{i}">']
        for j, value in enumerate(row):
            sheet += [f'<c r="{chr(65 + j)}{i}" t="inlineStr"><is><t>{xml.sax.saxutils.escape(value)}</t></is></c>']
        sheet += ['</row>']
    sheet += ['</sheetData></worksheet>']
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for path, data in {
            "[Content_Types].xml": content, "_rels/.rels": package, "xl/workbook.xml": book,
            "xl/_rels/workbook.xml.rels": relationships, "xl/worksheets/sheet1.xml": "".join(sheet)
        }.items():
            archive.writestr(path, data)
    return buffer.getvalue()


def login(phone, temporary, permanent, role):
    client = Client()
    profile = client.send("/api/auth/login", {"phone": phone, "password": temporary})
    assert profile["mustChangePassword"] and profile["role"] == role
    client.send("/api/villages", status=403)
    client.send("/api/auth/change-password", {"currentPassword": temporary, "newPassword": TOO_SHORT}, status=400)
    profile = client.send("/api/auth/change-password", {"currentPassword": temporary, "newPassword": permanent})
    assert not profile["mustChangePassword"]
    assert client.send("/api/auth/me")["role"] == role
    return client


def main():
    anonymous = Client()
    assert anonymous.send("/api/health") == {"status": "ok"}
    assert b"Party Platform" in anonymous.send("/")
    anonymous.send("/api/villages", status=401)
    initial_brand = anonymous.send('/api/branding')
    assert initial_brand['partyName'] is None and initial_brand['logoUrl'] is None
    assert initial_brand['themeColor'] == '#591b57'
    assert initial_brand['schemeHeadingMode'] == 'General'
    anonymous.send('/api/branding/logo', status=404)
    initial = os.environ["MVP_ADMIN_TEMP_PASSWORD"]
    anonymous.send("/api/auth/login", {"phone": "9876500000", "password": initial}, status=403, protect=False)
    anonymous.send("/api/auth/login", {"phone": "9876500000", "password": "wrong"}, status=401)

    previous = os.environ.get("MVP_PREVIOUS_ADMIN_PASSWORD")
    if previous:
        anonymous.send("/api/auth/login", {"phone": "9876500000", "password": previous}, status=401)

    admin = login("+91 9876500000", initial, PERMANENT, "Admin")
    branding_path = '/api/admin/branding'
    brand_input = {'partyName': 'Example Civic Party', 'themeColor': '#2D56A3', 'schemeHeadingMode': 'Required',
                   'revision': initial_brand['revision']}
    png = b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aev0AAAAASUVORK5CYII=')
    anonymous.send(branding_path, brand_input, brand_form=True, logo=png, status=401)
    admin.send(branding_path, {**brand_input, 'themeColor': '#12345g'}, brand_form=True, status=400)
    admin.send(branding_path, {**brand_input, 'schemeHeadingMode': 'Both'}, brand_form=True, status=400)
    admin.send(branding_path, brand_input, brand_form=True, logo=b'<svg>bad image</svg>', status=400)
    brand = admin.send(branding_path, brand_input, brand_form=True, logo=png)
    assert brand['partyName'] == brand_input['partyName'] and brand['revision'] != initial_brand['revision']
    assert brand['themeColor'] == '#2d56a3'
    assert brand['schemeHeadingMode'] == 'Required'
    assert anonymous.send('/api/branding') == brand and anonymous.send(brand['logoUrl']) == png
    admin.send(branding_path, brand_input, brand_form=True, status=409)
    renamed = admin.send(branding_path, {'partyName': 'Example Party', 'revision': brand['revision']}, brand_form=True)
    assert renamed['logoUrl'] != brand['logoUrl'] and anonymous.send(renamed['logoUrl']) == png
    assert renamed['themeColor'] == brand['themeColor']
    assert renamed['schemeHeadingMode'] == 'Required'
    district = admin.send("/api/admin/areas/district", {"name": "Pilot District"})["id"]
    mandal_a = admin.send("/api/admin/areas/mandal", {"name": "Mandal A", "parentId": district})["id"]
    mandal_b = admin.send("/api/admin/areas/mandal", {"name": "Mandal B", "parentId": district})["id"]
    village = admin.send("/api/admin/areas/village", {"name": "Pilot Village", "parentId": mandal_a})["id"]
    other = admin.send("/api/admin/areas/village", {"name": "Other Village", "parentId": mandal_b})["id"]
    progress = next(row for row in admin.send('/api/villages') if row['id'] == village)
    assert progress['state'] is None and progress['finalizedAt'] is None
    assert (progress['districtId'], progress['mandalId']) == (district, mandal_a)
    housing_id = admin.send("/api/admin/schemes", {"name": "Housing"})["id"]
    admin.send("/api/admin/accounts", {"displayName": "Short password fixture", "phone": "9876510002",
        "role": "PartyChief", "temporaryPassword": TOO_SHORT}, status=400)
    accounts = {}
    for index, (role, area) in enumerate([
        ("VillageHead", village), ("MandalHead", mandal_a), ("PartyChief", None), ("DistrictHead", district),
    ], 1):
        phone = f"987650000{index}"
        account = admin.send("/api/admin/accounts",
                             {"displayName": role, "phone": phone, "role": role,
                              "areaId": area, "temporaryPassword": TEMPORARY})
        accounts[role] = (account["id"], phone, login(phone, TEMPORARY, PERMANENT, role))

    head, mandal, chief, district_head = (accounts[role][2] for role in (
        "VillageHead", "MandalHead", "PartyChief", "DistrictHead"))
    path = f"/api/villages/{village}"
    admin_path = f"/api/admin/villages/{village}"
    head.send(branding_path, {'partyName': 'Unauthorized', 'revision': renamed['revision']}, brand_form=True, status=403)
    assert chief.send('/api/branding') == renamed
    assert [row["id"] for row in mandal.send("/api/villages")] == [village]
    assert len(district_head.send("/api/villages")) == 2
    mandal.send(f"/api/villages/{other}/summary", status=404)
    chief.send(path + "/work", status=404)
    head.send("/api/admin/setup", status=403)
    for role, status in (("VillageHead", 409), ("VillagePresident", 400)):
        admin.send("/api/admin/accounts", {"displayName": "Extra role", "phone": "9876510000",
            "role": role, "areaId": village, "temporaryPassword": TEMPORARY}, status=status)

    dashboard_path = "/api/chief/dashboard"
    search_path = "/api/chief/people/search"
    print_path = "/api/chief/people/print"
    anonymous.send(dashboard_path, status=401)
    anonymous.send(search_path, {"query": "example"}, status=401)
    anonymous.send(print_path, status=401)
    for client in (admin, mandal, district_head, head):
        client.send(dashboard_path, status=403)
        client.send(search_path, {"query": "example"}, status=403)
        client.send(print_path, status=403)
    empty = chief.send(dashboard_path + f"?districtId={district}")
    assert empty["totalVillages"] == 2 and empty["finalizedVillages"] == 0 and empty["voterCount"] == 0
    assert chief.send(search_path, {"villageId": village})["people"] == []
    chief.send(search_path, {"villageId": -1}, status=404)
    chief.send(search_path, {"query": "a"}, status=400)

    header = ["క్రమ సంఖ్య", "ఓటరు పేరు", "ఇంటి సంఖ్య", "సంబంధం", "తండ్రి / భర్త పేరు", "Age", "Gender"]
    first = ["1", "Example One", "A-10", "Father", "Example Parent", "24", "స్త్రీ"]
    second = ["2", "Example Two", "A-10", "Father", "Example Parent", "40", "M"]
    third = ["3", "Example Three", "A-11", "Father", "Another Parent"]
    invalid = workbook([header, first, first])
    valid = workbook([header, first, second, third])
    assert admin.send(admin_path + "/preview", file=invalid)["errorCount"] == 1
    admin.send(admin_path + "/import", file=invalid, status=400)
    assert admin.send(admin_path + "/preview", file=valid)["voters"] == 3
    assert admin.send(admin_path + "/import", file=valid)["households"] == 2
    admin.send(admin_path + "/import", file=valid, status=409)
    assert next(row for row in admin.send('/api/villages') if row['id'] == village)['state'] == 'Ready'
    admin.send(admin_path + "/start", {}, status=204)
    assert next(row for row in admin.send('/api/villages') if row['id'] == village)['state'] == 'Validating'

    work = head.send(path + "/work")
    assert work["total"] == 5 and work["marked"] == 0 and len(work["voters"]) == 3
    one, two, three = work["voters"]
    first_id = one["party"]["id"]
    scheme_id = one["schemes"][0]["id"]
    assert two["schemes"][0]["id"] == scheme_id and three["schemes"][0]["id"] != scheme_id
    head.send(path + "/submit", {"round": 1}, status=409)
    head.send(path + "/phones", {"phones": [{"voterId": one["id"], "phoneNumber": "invalid"}]}, status=400)
    mandal.send(path + "/phones", status=404)
    anonymous.send('/api/chief/calls/preview', status=401)
    head.send('/api/chief/calls/preview', status=403)
    admin.send(path + "/submit", {"round": 1}, status=404)
    head.send(path + "/marks", {"round": 1, "marks": [
        {"itemId": first_id, "value": "Green"}, {"itemId": scheme_id, "value": "Yes"},
    ], "phones": [{"voterId": one["id"], "phoneNumber": "+91 9000012345"},
                  {"voterId": two["id"], "phoneNumber": "9000012345"}]}, status=204)
    work = head.send(path + "/work")
    assert work["marked"] == 2
    assert all(voter["schemes"][0]["value"] == "Yes" for voter in work["voters"][:2])
    assert work["voters"][2]["schemes"][0]["value"] is None
    unanswered = head.send(path + "/work?unansweredOnly=true")
    assert unanswered["unansweredPartyCount"] == 2 and unanswered["unansweredSchemeCount"] == 1
    assert {row["id"] for row in unanswered["voters"]} == {two["id"], three["id"]}
    assert mandal.send(path + "/summary") == {"finalized": False}

    head.send(path + "/marks", {"round": 1, "marks": [
        {"itemId": two["party"]["id"], "value": "Neutral"},
        {"itemId": three["party"]["id"], "value": "Red"},
        {"itemId": three["schemes"][0]["id"], "value": "No"},
    ]}, status=204)
    complete = head.send(path + "/work?unansweredOnly=true")
    assert complete["marked"] == complete["total"] == 5 and complete["voters"] == []
    head.send(path + "/submit", {"round": 1}, status=204)
    ready = next(row for row in admin.send('/api/villages') if row['id'] == village)
    assert ready['state'] == 'Finalized' and ready['finalizedAt']
    summary = mandal.send(path + "/summary")
    assert summary["finalized"] and summary["voterCount"] == 3 and summary["householdCount"] == 2
    assert [(s["name"], s["households"], s["voters"]) for s in summary["schemes"]] == [("Housing", 1, 2)]
    assert {row["value"]: row["count"] for row in summary["party"]} == {"Green": 1, "Neutral": 1, "Red": 1}
    assert chief.send(path + "/summary") == summary
    assert district_head.send(path + "/summary") == summary
    head.send(path + "/submit", {"round": 1}, status=409)
    head.send(path + "/marks", {"round": 1, "marks": [{"itemId": first_id, "value": "Red"}]}, status=409)

    selected = chief.send(dashboard_path + f"?villageId={village}")
    assert (selected["totalVillages"], selected["finalizedVillages"], selected["voterCount"],
            selected["householdCount"]) == (1, 1, 3, 2)
    assert {entry["value"]: entry["total"] for entry in selected["party"]} == {"Green": 1, "Neutral": 1, "Red": 1}
    assert {entry["value"]: entry["total"] for entry in selected["gender"]} == {"Female": 1, "Male": 1, "Unspecified": 1}
    assert {"ageBand": "unspecified", "status": "Red", "total": 1} in selected["age"]
    assert "Example One" not in json.dumps(selected) and "A-10" not in json.dumps(selected)
    scheme = chief.send(dashboard_path + f"?villageId={village}&schemeId={housing_id}")
    assert (scheme["voterCount"], scheme["householdCount"]) == (2, 1)
    assert scheme["beneficiaries"] == [{"schemeId": housing_id, "voters": 2, "households": 1}]
    combined_query = (f"?districtId={district}&mandalId={mandal_a}&villageId={village}"
                      f"&schemeId={housing_id}&ageBand=18-29&gender=Female&status=Green")
    combined_filter = chief.send(dashboard_path + combined_query)
    assert (combined_filter["voterCount"], combined_filter["householdCount"]) == (1, 1)
    printable = chief.send(print_path + combined_query).decode()
    assert '--theme: #2d56a3' in printable
    assert '<td>Example One</td><td>&#x2B;919000012345</td>' in printable
    assert 'Example Two' not in printable and 'Example Three' not in printable
    report = chief.send(print_path + f'?villageId={village}').decode()
    assert report.count('&#x2B;919000012345') == 2 and '<td>Example Three</td><td>&#x2014;</td>' in report
    assert 'No voters matched' in chief.send(print_path + f'?villageId={other}').decode()
    chief.send(print_path + '?ageBand=wrong', status=400)
    call_scope = f"villageId={village}"
    preview_path = '/api/chief/calls/preview?' + call_scope
    assert chief.send(preview_path)['uniquePhones'] == 0
    head.send(path + '/phones', {'phones': [
        {'voterId': one['id'], 'phoneNumber': '9000012345', 'voiceCallConsent': True},
        {'voterId': two['id'], 'phoneNumber': '9000012345', 'voiceCallConsent': True},
    ]}, status=204)
    call_preview = chief.send(preview_path)
    assert (call_preview["matchingVoters"], call_preview["withPhone"],
            call_preview["missingPhone"], call_preview["uniquePhones"]) == (3, 2, 1, 1)
    assert chief.send(preview_path + '&status=Green')["matchingVoters"] == 1
    stored_numbers = head.send(path + '/phones')["people"]
    assert [row["phoneNumber"] for row in stored_numbers] == ['+919000012345', '+919000012345', None]
    head.send(path + '/phones', {"phones": [{"voterId": two["id"], "phoneNumber": "9000012346"}]}, status=204)
    assert chief.send(preview_path)['uniquePhones'] == 1
    assert head.send(path + '/phones')['people'][1]['voiceCallConsentAt'] is None
    head.send(path + '/phones', {'phones': [
        {'voterId': two['id'], 'phoneNumber': '9000012346', 'voiceCallConsent': True},
    ]}, status=204)
    chief.send(path + '/phones', status=404)
    assert chief.send(path + '/summary') == summary
    audio = io.BytesIO()
    with wave.open(audio, 'wb') as recording:
        recording.setparams((1, 2, 8000, 0, 'NONE', 'not compressed'))
        recording.writeframes(b'\0' * 1600)
    batch_id = '1be86723-a472-4ca2-a1fb-35d6eb439daf'
    simulate = '/api/chief/calls/test?' + call_scope + '&id=' + batch_id
    chief.send(simulate, call_preview['token'], recording=audio.getvalue(), status=409)
    head.send(simulate, call_preview['token'], recording=audio.getvalue(), status=403)
    new_preview = chief.send(preview_path)
    assert new_preview['uniquePhones'] == 2
    chief.send(simulate, new_preview['token'], recording=b'not audio data', status=400)
    receipt = chief.send(simulate, new_preview['token'], recording=audio.getvalue())
    assert receipt['status'] == 'Simulating' and receipt['totalCalls'] == 2
    receipt_path = '/api/chief/calls/test/' + batch_id
    for attempt in range(20):
        receipt = chief.send(receipt_path)
        if receipt['status'] == 'Simulated':
            break
        time.sleep(.25)
    assert receipt['status'] == 'Simulated' and receipt['simulatedCalls'] == 2
    assert receipt['progress']['pending'] == 0
    assert [(row['lastFour'], row['status']) for row in receipt['progress']['outcomes']] == [('2345', 'Completed'), ('2346', 'Busy')]
    assert '+919000012345' not in json.dumps(receipt)
    assert chief.send(simulate, new_preview['token'], recording=audio.getvalue()) == receipt
    assert chief.send('/api/chief/calls/test/' + batch_id) == receipt
    assert receipt['applied']['scope']['village']['name'] == 'Pilot Village'
    assert receipt['applied']['filters']['villageId'] == village
    text_id = 'aa68b4eb-df9c-4770-a88f-98c6b6f8e379'
    text_path = '/api/chief/whatsapp/test?' + call_scope + '&status=Green&id=' + text_id
    filtered_preview = chief.send(preview_path + '&status=Green&channel=WhatsApp')
    text_payload = {'message': 'Sample test message', 'previewToken': filtered_preview['token']}
    anonymous.send(text_path, text_payload, status=401)
    head.send(text_path, text_payload, status=403)
    chief.send(text_path, {**text_payload, 'message': '   '}, status=400)
    chief.send(text_path, {**text_payload, 'message': 'x' * 4097}, status=400)
    chief.send(text_path, {**text_payload, 'previewToken': new_preview['token']}, status=409)
    message_receipt = chief.send(text_path, text_payload)
    assert message_receipt['channel'] == 'WhatsApp' and message_receipt['simulatedMessages'] == 1
    assert message_receipt['applied']['filters']['status'] == 'Green'
    assert 'Sample test message' not in json.dumps(message_receipt)
    assert chief.send(text_path, text_payload) == message_receipt
    assert chief.send('/api/chief/whatsapp/test/' + text_id) == message_receipt
    chief.send('/api/chief/calls/test/' + text_id, status=404)
    history = '/api/chief/batches'
    anonymous.send(history, status=401)
    head.send(history, status=403)
    chief.send(history + '?channel=Other', status=400)
    chief.send(history + '?page=0', status=400)
    all_batches = chief.send(history)
    assert all_batches['page'] == 1 and not all_batches['hasNext']
    assert [row['id'] for row in all_batches['batches']] == [text_id, batch_id]
    assert chief.send(history + '?page=2')['batches'] == []
    for expected_channel, expected_id, expected_voters, expected_phones in (
            ('PhoneCall', batch_id, 3, 2), ('WhatsApp', text_id, 1, 1)):
        entry, = chief.send(history + '?channel=' + expected_channel)['batches']
        assert entry['id'] == expected_id and entry['channel'] == expected_channel and entry['status'] == 'Simulated'
        assert (entry['matchingVoters'], entry['uniquePhones']) == (expected_voters, expected_phones)
        assert set(entry) == {'id', 'channel', 'createdAt', 'matchingVoters', 'uniquePhones', 'status'}
    for deleted_id, deleted_receipt in ((batch_id, receipt_path), (text_id, '/api/chief/whatsapp/test/' + text_id)):
        delete_path = f'{history}/{deleted_id}/delete'
        anonymous.send(delete_path, {}, status=401)
        admin.send(delete_path, {}, status=403)
        chief.send(delete_path, {}, status=204)
        chief.send(delete_path, {}, status=404)
        chief.send(deleted_receipt, status=404)
    assert chief.send(history)['batches'] == []
    no_scheme = chief.send(dashboard_path + f"?villageId={village}&noScheme=true&ageBand=unspecified")
    assert no_scheme["voterCount"] == 1 and no_scheme["party"] == [{"value": "Red", "total": 1}]
    today_india = datetime.now(timezone(timedelta(hours=5, minutes=30))).date().isoformat()
    assert chief.send(dashboard_path + f"?villageId={village}&from={today_india}&to={today_india}")["voterCount"] == 3
    assert chief.send(dashboard_path + f"?villageId={village}&to=2000-01-01")["voterCount"] == 0
    for invalid in ('ageBand=wrong', 'from=2026-12-04&to=2026-12-03',
                    f'schemeId={housing_id}&noScheme=true', f'villageId={village}&mandalId={mandal_b}'):
        chief.send(dashboard_path + '?' + invalid, status=400)

    other_head_phone = "9876510001"
    admin.send("/api/admin/accounts", {"displayName": "Other Village Head", "phone": other_head_phone,
        "role": "VillageHead", "areaId": other, "temporaryPassword": TEMPORARY})
    other_head = login(other_head_phone, TEMPORARY, PERMANENT, "VillageHead")
    admin.send(f"/api/admin/villages/{other}/import", file=workbook([header, first]))
    assert chief.send(search_path, {"query": "a-10"})["people"] == []
    matching = chief.send(search_path, {"query": "+91 (90000) 12345"})["people"]
    assert len(matching) == 1 and matching[0]['village']['id'] == village
    assert set(matching[0]) == {"id", "name", "phoneNumber", "age", "village"}
    assert matching[0]['phoneNumber'] == '+919000012345' and matching[0]['age'] == 24
    assert len(chief.send(search_path, {"villageId": village, "query": "12346"})["people"]) == 1
    assert chief.send(search_path, {"villageId": other, "query": "12346"})["people"] == []
    scoped_people = chief.send(search_path, {"villageId": village, "query": "eXaMpLe oNe"})
    assert scoped_people["village"]["id"] == village and len(scoped_people["people"]) == 1
    assert chief.send(search_path, {"query": "%_"})["people"] == []
    admin.send(f"/api/admin/villages/{other}/start", {}, status=204)
    other_path = f"/api/villages/{other}"
    other_voter = other_head.send(other_path + "/work")["voters"][0]
    other_head.send(other_path + "/marks", {"round": 1, "marks": [
        {"itemId": other_voter["party"]["id"], "value": "Neutral"},
        {"itemId": other_voter["schemes"][0]["id"], "value": "No"},
    ]}, status=204)
    other_head.send(other_path + "/submit", {"round": 1}, status=204)
    blocked_imported_village = f'/api/admin/areas/village/{other}/delete'
    blocked = admin.send(blocked_imported_village, {'name': 'Other Village'}, status=409)
    assert 'imported batch' in blocked['message']
    both = chief.send(dashboard_path + f"?districtId={district}")
    assert (both["totalVillages"], both["finalizedVillages"], both["voterCount"], both["householdCount"]) == (2, 2, 4, 3)
    assert chief.send(dashboard_path + f"?mandalId={mandal_b}")["voterCount"] == 1
    assert chief.send(dashboard_path + f"?mandalId={mandal_a}")["voterCount"] == 3

    published_path = path + '/finalized-answers'
    published = head.send(published_path)
    original_answers = published['voters']
    party_id = original_answers[0]['party']['id']
    scheme_id = original_answers[0]['schemes'][0]['id']
    assert scheme_id == original_answers[1]['schemes'][0]['id']
    edit = {'reviewId': published['reviewId'], 'confirmed': True, 'currentPassword': PERMANENT, 'changes': [
        {'itemId': party_id, 'previousValue': 'Green', 'value': 'Red'},
        {'itemId': scheme_id, 'previousValue': 'Yes', 'value': 'No'},
    ]}
    anonymous.send(published_path, edit, status=401)
    other_head.send(published_path, status=404)
    other_head.send(published_path, edit, status=404)
    for viewer in (admin, chief, district_head, mandal):
        viewer.send(published_path, edit, status=404)
    head.send(published_path, {**edit, 'confirmed': False}, status=400)
    head.send(published_path, {**edit, 'currentPassword': 'incorrect'}, status=400)
    head.send(published_path, {**edit, 'reviewId': published['reviewId'] + 1}, status=409)
    head.send(published_path, {**edit, 'changes': [*edit['changes'],
        {'itemId': other_voter['party']['id'], 'previousValue': 'Neutral', 'value': 'Green'}]}, status=400)
    assert head.send(published_path) == published
    head.send(published_path, edit, status=204)
    head.send(published_path, edit, status=204)  # Retrying the same save leaves the answer unchanged.
    head.send(published_path, {**edit, 'changes': [
        {'itemId': party_id, 'previousValue': 'Green', 'value': 'Neutral'},
    ]}, status=409)
    for viewer in (head, admin, chief, district_head, mandal):
        rows = viewer.send(published_path)['voters']
        assert rows[0]['party']['value'] == 'Red' and rows[1]['party']['value'] == 'Neutral'
        assert [row['schemes'][0]['value'] for row in rows[:2]] == ['No', 'No']
        assert all(row['phoneNumber'] is None for row in rows)
        revised = viewer.send(path + '/summary')
        assert revised['finalized'] and not revised['schemes']
        assert {row['value']: row['count'] for row in revised['party']} == {'Red': 2, 'Neutral': 1}
    assert chief.send(dashboard_path + f'?villageId={village}&status=Red')['voterCount'] == 2
    assert chief.send(dashboard_path + f'?villageId={village}&schemeId={housing_id}')['voterCount'] == 0
    assert chief.send(search_path, {'villageId': village})['finalized']
    head.send(published_path, {**edit, 'changes': [
        {'itemId': change['itemId'], 'previousValue': change['value'], 'value': change['previousValue']}
        for change in edit['changes']
    ]}, status=204)

    admin.send(f"/api/admin/areas/village/{village}", {"name": "Pilot Village", "parentId": mandal_b})
    mandal.send(path + "/summary", status=404)
    mandal.send(published_path, status=404)
    assert chief.send(path + "/summary") == summary
    admin.send("/api/admin/accounts/" + accounts["VillageHead"][0] + "/reset", {"temporaryPassword": TEMPORARY}, status=204)
    head.send("/api/auth/me", status=401)
    head = login(accounts["VillageHead"][1], TEMPORARY, PERMANENT, "VillageHead")
    admin.send(admin_path + "/delete-import", {"villageName": "Wrong"}, status=400)
    admin.send(admin_path + "/delete-import", {"villageName": "Pilot Village"}, status=204)
    assert chief.send(path + "/summary") == {"finalized": False}

    paged = workbook([header] + [[str(i), f"Practice Voter {i}", "B-10", "Father", "Example Parent"]
                                  for i in range(1, 27)])
    admin.send(admin_path + "/import", file=paged)
    admin.send(admin_path + "/start", {}, status=204)
    first_page = head.send(path + "/work")
    assert first_page["pageCount"] == 2 and len(first_page["voters"]) == 25
    marks = [{"itemId": voter["party"]["id"], "value": "Neutral"} for voter in first_page["voters"]]
    marks.append({"itemId": first_page["voters"][0]["schemes"][0]["id"], "value": "No"})
    head.send(path + "/marks", {"round": 1, "marks": marks}, status=204)
    progress = head.send(path + "/work?unansweredOnly=true")
    assert progress["unansweredPartyCount"] == 1 and progress["unansweredSchemeCount"] == 0
    assert progress["pageCount"] == 1 and len(progress["voters"]) == 1
    head.send(path + "/submit", {"round": 1}, status=409)
    head.send(path + "/marks", {"round": 1,
        "marks": [{"itemId": progress["voters"][0]["party"]["id"], "value": "Neutral"}]}, status=204)
    head.send(path + "/submit", {"round": 1}, status=204)
    assert chief.send(path + "/summary")["voterCount"] == 26
    admin.send(admin_path + "/delete-import", {"villageName": "Pilot Village"}, status=204)

    admin.send(admin_path + "/import", file=workbook([header] + [
        [str(i), f"Search Person {i}", "S-10", "Father", "Example Parent"] for i in range(1, 32)]))
    people_page = chief.send(search_path, {"villageId": village})
    assert len(people_page["people"]) == 30 and people_page["nextCursor"] == people_page["people"][-1]["id"]
    last_people = chief.send(search_path, {"villageId": village, "after": people_page["nextCursor"]})
    assert len(last_people["people"]) == 1 and last_people["nextCursor"] is None
    admin.send(admin_path + "/delete-import", {"villageName": "Pilot Village"}, status=204)

    chief.send("/api/auth/logout", {}, status=204)
    chief.send("/api/auth/me", status=401)
    chief_id, chief_phone, _ = accounts["PartyChief"]
    reset = f"/api/admin/accounts/{chief_id}/reset"
    admin.send(reset, {"temporaryPassword": TOO_SHORT}, status=400)
    long_temporary = "Temporary test password " * 13
    long_permanent = "Permanent test password " * 13
    admin.send(reset, {"temporaryPassword": long_temporary}, status=204)
    login(chief_phone, long_temporary, long_permanent, "PartyChief")
    assert Client().send("/api/auth/login", {"phone": chief_phone, "password": long_permanent})["role"] == "PartyChief"
    reset_name = admin.send(branding_path, {'revision': renamed['revision'], 'removePartyName': 'true'}, brand_form=True)
    assert reset_name['partyName'] is None and anonymous.send(reset_name['logoUrl']) == png
    restored_name = admin.send(branding_path, {'partyName': 'Example Party', 'revision': reset_name['revision']}, brand_form=True)
    removed = admin.send(branding_path, {'revision': restored_name['revision'], 'removeLogo': 'true'}, brand_form=True)
    assert removed['logoUrl'] is None and removed['partyName'] == 'Example Party' and anonymous.send('/api/branding') == removed
    general = admin.send(branding_path, {'revision': removed['revision'], 'schemeHeadingMode': 'General'}, brand_form=True)
    assert general['schemeHeadingMode'] == 'General' and chief.send('/api/branding') == general
    assert removed['themeColor'] == '#2d56a3'
    anonymous.send('/api/branding/logo', status=404)

    temp_district = admin.send('/api/admin/areas/district', {'name': 'District to remove'})['id']
    temp_mandal = admin.send('/api/admin/areas/mandal', {'name': 'Mandal to remove', 'parentId': temp_district})['id']
    temp_village = admin.send('/api/admin/areas/village', {'name': 'Village to remove', 'teluguName': 'గ్రామం', 'parentId': temp_mandal})['id']
    district_delete = f'/api/admin/areas/district/{temp_district}/delete'
    mandal_delete = f'/api/admin/areas/mandal/{temp_mandal}/delete'
    village_delete = f'/api/admin/areas/village/{temp_village}/delete'
    head.send(village_delete, {'name': 'Village to remove'}, status=403)
    admin.send(village_delete, {'name': 'Wrong'}, status=400)
    admin.send(district_delete, {'name': 'District to remove'}, status=409)
    admin.send(mandal_delete, {'name': 'Mandal to remove'}, status=409)
    linked = admin.send('/api/admin/accounts', {'displayName': 'Linked fixture', 'phone': '9876510005',
        'role': 'VillageHead', 'areaId': temp_village, 'isEnabled': False, 'temporaryPassword': TEMPORARY})
    assert 'Disabled accounts' in admin.send(village_delete, {'name': 'Village to remove'}, status=409)['message']
    admin.send('/api/admin/accounts/' + linked['id'], {'displayName': 'Linked fixture', 'phone': '9876510005',
        'role': 'VillageHead', 'areaId': other, 'isEnabled': False})
    admin.send(village_delete, {'name': 'గ్రామం'}, status=204)
    admin.send(mandal_delete, {'name': 'Mandal to remove'}, status=204)
    admin.send(district_delete, {'name': 'District to remove'}, status=204)
    setup = admin.send('/api/admin/setup')
    assert all(row['id'] != temp_village for row in setup['villages'])
    assert all(row['id'] != temp_mandal for row in setup['mandals'])
    assert all(row['id'] != temp_district for row in setup['districts'])
    print("MVP smoke passed: safe area deletion, independent branding removal, test-batch deletion, and existing workflows.")


if __name__ == "__main__":
    main()

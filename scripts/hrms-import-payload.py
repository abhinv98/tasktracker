#!/usr/bin/env python3
"""Builds the payload for hrImport:fromHrmsApp from an export of the old HRMS app.

On the server, in /var/www/management:   npx convex export --path /root/hrms-export.zip
Then:   python3 hrms-import-payload.py /root/hrms-export.zip [--save] > payload.json
Without --save the payload asks for a dry run. The file holds names and
emails: keep it out of the repository and delete it and the export afterwards.
"""
import json, sys, zipfile

z = zipfile.ZipFile(sys.argv[1])
rows = lambda t: [json.loads(l) for l in z.open(f"{t}/documents.jsonl")]
keep = lambda d, ks: {k: d[k] for k in ks if d.get(k) not in (None, "")}

payload = {
    "dryRun": "--save" not in sys.argv,
    "departments": [
        {"key": d["_id"], **keep(d, ["name", "code", "description"]), **({"headKey": d["headId"]} if d.get("headId") else {})}
        for d in rows("departments")
    ],
    "people": [
        {
            "key": e["_id"],
            "email": e["email"],
            "name": f'{e.get("firstName", "")} {e.get("lastName", "")}'.strip(),
            **({"userId": e["tasktrackerUserId"]} if e.get("tasktrackerUserId") else {}),
            **({"departmentKey": e["departmentId"]} if e.get("departmentId") else {}),
            **({"managerKey": e["managerId"]} if e.get("managerId") else {}),
            **keep(e, ["employmentType", "workLocation", "employeeCode", "designation"]),
        }
        for e in rows("employees")
    ],
    "leaveTypes": [
        keep(t, ["name", "code", "annualQuota", "paid", "carryForward", "maxCarryForward", "accrueMonthly", "creditBased", "allowHalfDay"])
        for t in rows("leaveTypes")
        if t.get("active", True)
    ],
    "holidays": [{"name": h["name"], "date": h["date"], "optional": bool(h.get("optional"))} for h in rows("holidays")],
}
shifts = [s for s in rows("shifts") if s.get("isDefault")]
if shifts:
    s = shifts[0]
    payload["shift"] = {
        **keep(s, ["name", "startTime", "endTime", "timezone"]),
        **{k: int(s[k]) for k in ("graceMinutes", "fullDayMinutes", "halfDayMinutes")},
        "workingDays": [int(d) for d in s["workingDays"]],
    }
json.dump(payload, sys.stdout)

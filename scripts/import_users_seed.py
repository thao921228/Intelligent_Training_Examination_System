#!/usr/bin/env python3
"""从 server/data/users_seed.csv 批量导入用户（与 /api/users/import 规则一致：默认密码=工号，角色=employee）。"""
from __future__ import annotations

import csv
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, os.path.join(ROOT, 'server'))

import db  # noqa: E402


def main() -> None:
    db.init_db()
    path = os.path.join(ROOT, 'server', 'data', 'users_seed.csv')
    if not os.path.isfile(path):
        print(f'文件不存在: {path}', file=sys.stderr)
        sys.exit(1)

    created = 0
    skipped: list[tuple[str, str, str]] = []
    with open(path, 'r', encoding='utf-8-sig', newline='') as f:
        reader = csv.reader(f)
        next(reader, None)  # header
        for row in reader:
            while len(row) < 7:
                row.append('')
            eid, name, email, job_title, center, department, sub_department = [x.strip() for x in row[:7]]
            if not eid or not email:
                skipped.append((eid, email, '工号或邮箱为空'))
                continue
            if db.email_exists(email):
                skipped.append((eid, email, '邮箱已存在'))
                continue
            if db.find_user_by_employee_id(eid):
                skipped.append((eid, email, '工号已存在'))
                continue
            db.create_user(
                name=name or eid,
                email=email,
                password=eid,
                role='employee',
                employee_id=eid,
                center=center,
                department=department,
                sub_department=sub_department,
                job_title=job_title,
                must_change_password=True,
            )
            created += 1

    print(f'已创建 {created} 个用户，跳过 {len(skipped)} 条')
    for eid, em, reason in skipped[:30]:
        print(f'  {eid} / {em} — {reason}')
    if len(skipped) > 30:
        print(f'  ... 另有 {len(skipped) - 30} 条')


if __name__ == '__main__':
    main()

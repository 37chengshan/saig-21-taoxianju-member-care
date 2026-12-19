from contextlib import closing
from sqlite3 import Row, connect

from engine.membership import check_reminder_compliance, send_reminder_with_consent_guard


def test_plain_language_is_allowed() -> None:
    assert check_reminder_compliance("今天第一锅面已出锅，欢迎第一次来的街坊。") == []


def test_hidden_spaces_cannot_change_the_message_policy() -> None:
    assert check_reminder_compliance("返 现，返\u200b现，养 胃") == ["返现", "养胃"]


def test_only_opted_in_members_with_an_active_channel_receive_reminders() -> None:
    with closing(connect(":memory:")) as conn:
        conn.row_factory = Row
        conn.executescript("""
            CREATE TABLE members (id, member_code, nickname, consent_notify, unsubscribed, notify_channel);
            CREATE TABLE notify_logs (member_code, channel, message, status, reason, created_at);
            INSERT INTO members VALUES
                (1, 'A', '甲', 1, 0, 'wechat_service'),
                (2, 'B', '乙', 0, 0, 'wechat_service'),
                (3, 'C', '丙', 1, 1, 'wechat_service'),
                (4, 'D', '丁', 1, 0, 'none');
        """)
        result = send_reminder_with_consent_guard(conn, "本周六正常营业。")
        assert [row["member_code"] for row in result["sent"]] == ["A"]
        assert {row["member_code"] for row in result["blocked"]} == {"B", "C", "D"}

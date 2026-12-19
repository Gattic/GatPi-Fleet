import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from fence import Authority, Lease, Trip, burn, overdue


class FenceTests(unittest.TestCase):
    def setUp(self):
        self.auth = Authority.new(100)
        self.lease = Lease(self.auth)
        self.first = self.auth.pair(1, 100, 100)
        self.lease.accept(self.first, 100)

    def test_closed_before_dual_grant_and_cancelled_forever_after_expiry(self):
        with self.assertRaises(Trip):
            Lease(self.auth).check(100)
        self.lease.check(127.99)
        with self.assertRaises(Trip):
            self.lease.accept(self.auth.pair(2, 128, 128), 128)
        with self.assertRaises(Trip):
            self.lease.accept(self.auth.pair(3, 129, 129), 129)

    def test_older_signal_bounds_both(self):
        self.lease.accept(self.auth.pair(2, 101, 110), 110)
        self.lease.check(128.99)
        with self.assertRaises(Trip):
            self.lease.check(129)

    def test_renewals_cannot_extend_the_original_hour(self):
        for i in range(1, 360):
            now = 100 + i * 10
            self.lease.accept(self.auth.pair(i + 1, now, now), now)
        self.lease.check(3697.99)
        with self.assertRaises(Trip):
            self.lease.check(3698)

    def test_bad_renewals_latch_closed(self):
        valid = self.auth.pair(2, 110, 110)
        for bad in (
            self.first,
            valid[:-1],
            valid[::-1],
            bytes(len(valid)),
            Authority.new(100).pair(2, 110, 110),
            self.auth.pair(2, 110, 100),
            self.auth.pair(2, 110, 111),
            self.auth.pair(2, 110, float("nan")),
        ):
            with self.subTest(packet=len(bad)):
                lease = Lease(self.auth)
                lease.accept(self.first, 100)
                with self.assertRaises(Trip):
                    lease.accept(bad, 110)
                with self.assertRaises(Trip):
                    lease.accept(valid, 110)

    def test_stale_or_mixed_signed_grant_is_not_a_quorum(self):
        initial = self.auth.pair(1, 100, 100)
        with self.assertRaisesRegex(Trip, "stale"):
            Lease(self.auth).accept(initial, 111)
        other_sequence = self.auth.pair(2, 100, 100)
        mid = len(initial) // 2
        for packet in (
            initial[:mid] + other_sequence[mid:],
            initial[mid:] + initial[:mid],
        ):
            with self.assertRaises(Trip):
                Lease(self.auth).accept(packet, 100)

    def test_clock_jump_suspend_and_regression(self):
        for now, slept, drift in ((99, 0, 0), (102, 1, 0), (101, 0, 5), (101, 0, -5)):
            with self.subTest(now=now, slept=slept, drift=drift):
                lease = Lease(self.auth)
                lease.accept(self.first, 100)
                with self.assertRaises(Trip):
                    lease.check(now, slept, drift)

    def test_restart_cannot_consume_a_burned_run(self):
        with TemporaryDirectory() as directory:
            burn(Path(directory), self.auth)
            with self.assertRaises(FileExistsError):
                burn(Path(directory), self.auth)

    def test_missed_review_does_not_expire_the_hold(self):
        self.assertFalse(overdue(86399))
        self.assertTrue(overdue(86400))
        self.assertTrue(overdue(172800))
        with self.assertRaises(Trip):
            self.lease.check(86500)


if __name__ == "__main__":
    unittest.main()

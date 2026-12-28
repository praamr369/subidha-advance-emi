from __future__ import annotations

from django.core.exceptions import ValidationError
from django.test import TestCase

from branch_control.models import Branch, BranchStatus


class BranchControlModelUnitTests(TestCase):
    """Unit tests for Branch model invariants and uniqueness."""

    def test_branch_create_and_unique_code_enforcement(self):
        b = Branch.objects.create(code="ASNL-02", name="Burnpur Sub-Branch")
        self.assertEqual(b.code, "ASNL-02")
        self.assertEqual(b.status, BranchStatus.ACTIVE)

        with self.assertRaises(ValidationError):
            Branch.objects.create(code="ASNL-02", name="Duplicate Branch")

    def test_branch_code_normalization_str(self):
        b, _ = Branch.objects.get_or_create(code="MAIN", defaults={"name": "Main Branch"})
        self.assertIn("MAIN", str(b))

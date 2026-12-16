"""Verify a signed Android release and create the public in-app update metadata."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

PACKAGE = 'in.shikshavertex.attendance'


def identity(package):
    match = re.fullmatch(
        r"package: name='in[.]shikshavertex[.]attendance' versionCode='([1-9][0-9]{0,9})' "
        r"versionName='([0-9]+(?:[.][0-9]+){1,2})'(?: .*)?",
        package,
    )
    if not match or int(match[1]) > 2_147_483_647 or len(match[2]) > 24:
        raise ValueError('Unexpected Android package or version.')
    return int(match[1]), match[2]


NOTES_FILE = Path(__file__).resolve().parents[2] / 'mobile' / 'android' / 'release-notes.json'
DEFAULT_NOTES = ['Attendance app improvements and fixes.']


def release_notes(version_name, notes_file=NOTES_FILE):
    """What's new for this version, shown in the update notification and dialog."""
    try:
        notes = json.loads(Path(notes_file).read_text()).get(version_name)
    except FileNotFoundError:
        notes = None
    if notes is None:
        return list(DEFAULT_NOTES)
    if (not isinstance(notes, list) or not 1 <= len(notes) <= 8
            or not all(isinstance(note, str) and note.strip() and len(note) <= 160 for note in notes)):
        raise ValueError(f'Release notes for {version_name} must be 1-8 short lines.')
    return [note.strip() for note in notes]


def prepare(folder, tools, pin, repo, commit, required=False):
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repo) or not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise ValueError('Invalid release repository or commit.')
    apk = folder / 'attendance.apk'
    certificate = subprocess.check_output([str(tools / 'apksigner'), 'verify', '--print-certs', str(apk)], text=True)
    expected = pin.read_text().strip().replace(':', '').upper()
    actual = re.findall(r'^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]+)$', certificate, flags=re.MULTILINE)
    if not re.fullmatch('[0-9A-F]{64}', expected) or [value.upper() for value in actual] != [expected]:
        raise ValueError('The APK does not match the pinned release key.')
    package = subprocess.check_output([str(tools / 'aapt'), 'dump', 'badging', str(apk)], text=True).splitlines()[0]
    version_code, version_name = identity(package)
    tag = f'attendance-v{version_name}-{commit[:7]}'
    size = apk.stat().st_size
    if not 0 < size <= 100 * 1024 * 1024:
        raise ValueError('The APK exceeds the supported download size.')
    with apk.open('rb') as binary:
        sha256 = hashlib.file_digest(binary, 'sha256').hexdigest()
    update = {
        'packageName': PACKAGE,
        'versionCode': version_code,
        'versionName': version_name,
        'apkUrl': f'https://github.com/{repo}/releases/download/{tag}/attendance.apk',
        'sha256': sha256,
        'size': size,
        'required': required,
        'notes': release_notes(version_name),
    }
    (folder / 'attendance-update.json').write_text(json.dumps(update, indent=2) + '\n')
    (folder / 'SHA256SUMS').write_text(f'{sha256}  attendance.apk\n')
    (folder / 'certificate.txt').write_text(certificate)
    detail = '\n'.join('- ' + note for note in update['notes']) + '\n\n'
    if version_name == '1.14':
        detail = ('This version adds the daily attendance workspace, the HR register, '
                  'the employee and HR guided tours, and checks for future updates.\n\n')
    (folder / 'release-notes.md').write_text(
        'Install **attendance.apk** directly on Android 9 or later. '
        'Use this link for the first installation or to upgrade a compatible direct installation.\n\n'
        + detail +
        'When a newer version is published, open the app and tap **Update**, then confirm in Android. '
        'Use the same app and signing identity to keep its local data.\n\n'
        f'Source commit: `{commit}`\n\nSigning certificate SHA-256: `{expected}`\n'
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--folder', required=True, type=Path)
    parser.add_argument('--tools', required=True, type=Path)
    parser.add_argument('--pin', required=True, type=Path)
    parser.add_argument('--repo', required=True)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--required', action='store_true', help='Omit Later in the update prompt')
    args = parser.parse_args()
    prepare(args.folder, args.tools, args.pin, args.repo, args.commit, args.required)


if __name__ == '__main__':
    main()

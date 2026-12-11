import ctypes
import json
import os
import tempfile
import types
import unittest
import wave
from unittest import mock

from murmur_engine import engine

SECOND = engine.SAMPLE_RATE

ENGINE = types.SimpleNamespace(
    FamilyExtension=type('FamilyExtension', (), {}), TranscribeError=Exception)


class Model:
    def __init__(self, *features):
        self.capabilities = types.SimpleNamespace(languages=('en',), supports_streaming=False)
        self.features = features

    def supports(self, feature):
        return feature in self.features


class AudioTest(unittest.TestCase):
    def test_samples_become_the_engine_scale(self):
        data = b''.join(value.to_bytes(2, 'little', signed=True) for value in (0, 16384, -32768, 32767))
        self.assertEqual(list(engine.samples_of(data)), [0.0, 0.5, -1.0, 32767 / 32768])

    def test_a_wave_file_is_read_whole(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'piece.wav')
            with wave.open(path, 'wb') as audio:
                audio.setframerate(engine.SAMPLE_RATE)
                audio.setnchannels(1)
                audio.setsampwidth(2)
                audio.writeframes(bytes(4 * SECOND))
            self.assertEqual(len(engine.read_wave(path)), 2 * SECOND)

    def test_a_wave_file_of_another_rate_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'piece.wav')
            with wave.open(path, 'wb') as audio:
                audio.setframerate(48000)
                audio.setnchannels(1)
                audio.setsampwidth(2)
                audio.writeframes(bytes(4))
            with self.assertRaises(engine.Refusal):
                engine.read_wave(path)


class SpeakersTest(unittest.TestCase):
    def test_a_stretch_goes_to_the_voice_heard_most_in_it(self):
        turns = [(0, 2 * SECOND, '1'), (2 * SECOND, 5 * SECOND, '2')]
        self.assertEqual(engine.speaker_at(SECOND, 4 * SECOND, turns), '2')

    def test_a_stretch_no_turn_covers_goes_to_the_nearest(self):
        turns = [(0, SECOND, '1'), (10 * SECOND, 12 * SECOND, '2')]
        self.assertEqual(engine.speaker_at(8 * SECOND, 9 * SECOND, turns), '2')

    def test_without_turns_there_is_no_speaker(self):
        self.assertIsNone(engine.speaker_at(0, SECOND, []))


class SpansTest(unittest.TestCase):
    def test_close_stretches_of_one_voice_become_one(self):
        stretches = [(0, 2 * SECOND), (2 * SECOND + SECOND // 2, 4 * SECOND)]
        self.assertEqual(engine.spans_of(stretches, [], 30 * SECOND), [(0, 4 * SECOND, None)])

    def test_a_long_pause_keeps_stretches_apart(self):
        stretches = [(0, SECOND), (3 * SECOND, 4 * SECOND)]
        self.assertEqual(len(engine.spans_of(stretches, [], 30 * SECOND)), 2)

    def test_no_span_grows_past_the_longest_the_model_takes(self):
        stretches = [(0, 2 * SECOND), (2 * SECOND, 4 * SECOND)]
        self.assertEqual(len(engine.spans_of(stretches, [], 3 * SECOND)), 2)

    def test_a_stretch_is_cut_where_the_voice_changes(self):
        turns = [(0, 2 * SECOND, '1'), (2 * SECOND, 4 * SECOND, '2')]
        self.assertEqual(engine.spans_of([(0, 4 * SECOND)], turns, 30 * SECOND),
                         [(0, 2 * SECOND, '1'), (2 * SECOND, 4 * SECOND, '2')])

    def test_a_voice_change_within_a_frame_of_the_end_leaves_the_stretch_whole(self):
        turns = [(0, 4 * SECOND - 224, '1'), (4 * SECOND - 224, 5 * SECOND, '2')]
        self.assertEqual(engine.spans_of([(0, 4 * SECOND)], turns, 30 * SECOND),
                         [(0, 4 * SECOND, '1')])

    def test_voice_changes_within_a_frame_of_each_other_cut_once(self):
        turns = [(0, 2 * SECOND, '1'), (2 * SECOND + 224, 4 * SECOND, '2')]
        self.assertEqual(engine.spans_of([(0, 4 * SECOND)], turns, 30 * SECOND),
                         [(0, 2 * SECOND, '1'), (2 * SECOND, 4 * SECOND, '2')])


class WordsTest(unittest.TestCase):
    def test_timed_words_land_where_their_span_starts(self):
        words = engine.words_from([(' Hallo ', 500, 900)], 'Hallo', 10 * SECOND, 12 * SECOND, None, [])
        self.assertEqual(words, [{'end': 10.9, 'speaker': None, 'start': 10.5, 'text': 'Hallo'}])

    def test_each_timed_word_takes_the_voice_it_was_said_in(self):
        turns = [(0, SECOND, '1'), (SECOND, 2 * SECOND, '2')]
        words = engine.words_from([('Ja', 100, 400), ('Nein', 1200, 1500)], 'Ja Nein', 0,
                                  2 * SECOND, '1', turns)
        self.assertEqual([word['speaker'] for word in words], ['1', '2'])

    def test_an_untimed_answer_spans_the_whole_stretch(self):
        words = engine.words_from([], ' Guten Morgen. ', SECOND, 3 * SECOND, '1', [])
        self.assertEqual(words, [{'end': 3.0, 'speaker': '1', 'start': 1.0, 'text': 'Guten Morgen.'}])

    def test_silence_says_nothing(self):
        self.assertEqual(engine.words_from([], '  ', 0, SECOND, None, []), [])


class SettingsTest(unittest.TestCase):
    def test_kinds_follow_the_engine_field_types(self):
        self.assertEqual(engine.kind_of(ctypes.c_bool), 'switch')
        self.assertEqual(engine.kind_of(ctypes.c_float), 'number')
        self.assertEqual(engine.kind_of(ctypes.c_int32), 'integer')
        self.assertEqual(engine.kind_of(ctypes.c_char_p), 'text')
        self.assertIsNone(engine.kind_of(ctypes.POINTER(ctypes.c_int32)))

    def test_a_model_that_can_leave_out_fillers_offers_the_transcript_style(self):
        described = engine.settings_of(ENGINE, Model('transcript_style'))
        self.assertEqual(described, [engine.setting(
            'transcript_style', 'choice', '', choices=['clean', 'verbatim'])])

    def test_a_chosen_transcript_style_reaches_every_run(self):
        options = engine.Options(ENGINE, Model('transcript_style'), {'transcript_style': 'clean'}, [])
        self.assertEqual(options.run, {'transcript_style': 'clean'})
        self.assertEqual(options.stream, {'transcript_style': 'clean'})

    def test_a_model_without_the_transcript_style_neither_offers_nor_takes_it(self):
        model = Model()
        self.assertEqual(engine.settings_of(ENGINE, model), [])
        options = engine.Options(ENGINE, model, {'transcript_style': 'clean'}, [])
        self.assertEqual(options.run, {})

    def test_a_transcript_style_the_engine_does_not_know_is_left_out(self):
        options = engine.Options(ENGINE, Model('transcript_style'), {'transcript_style': 'Clean'}, [])
        self.assertEqual(options.run, {})

    def test_a_refusal_keeps_only_what_went_wrong(self):
        error = RuntimeError('transcribe_stream_begin: invalid argument (status 1)')
        self.assertEqual(engine.reason(error), 'invalid argument')


class AnswerTest(unittest.TestCase):
    def test_an_unknown_command_answers_with_an_error(self):
        with mock.patch.object(engine.sys, 'argv', ['murmur_engine', 'sing']), \
                mock.patch('builtins.print') as printed:
            self.assertEqual(engine.main(), 1)
        self.assertEqual(json.loads(printed.call_args.args[0]), {'error': 'No command is named sing'})


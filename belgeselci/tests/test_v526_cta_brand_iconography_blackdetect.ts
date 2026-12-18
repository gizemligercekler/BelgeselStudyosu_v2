/**
 * Belgesel Stüdyosu v5.2.6 — Isolated 0-LLM Test Suite:
 *   1. YouTube CTA Dynamic Brand Identity (channelName + logo WYSIWYG, project isolation, placeholder inheritance, fallback)
 *   2. media-library/.gitignore shield + root .gitignore compatibility
 *   3. Iconography Catalog (ICONOGRAPHY_RULES: Hazreti Muhammed & Sebe Melikesi Belkıs / Billur Köşk) + 03_curator / 04_qa_auditor / postFilterVisionIssues
 *   4. Final MP4 Ölç 2-Stage blackdetect (pix_th=0.06:pic_th=0.99) + signalstats dark-infographic verification (pure + real ffmpeg synthetic MP4s in os.tmpdir())
 *   5. Offline User Guide v5.2.6 invariants (0 CDN, >=9 inline <svg>, v4.8.2, (00:23)) & red-line checks
 *
 * Strictly os.tmpdir(), 0 live LLM calls, cleaned up in finally.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  YOUTUBE_CTA_VARIANTS,
  isGenericCtaChannelPlaceholder,
  pickFirstRealCtaChannelName,
  resolveYoutubeCtaChannelName,
  resolveYoutubeCtaDisplayTitle,
  getYoutubeCtaChannelInitials,
} from '../src/utils/youtubeCtaCatalog.ts';

import {
  type BrandStoreContext,
  getProjectBrandStatus,
  findProjectOrSharedBrandLogo,
  writeGlobalBrandConfig,
  writeProjectBrandConfig,
  normalizePersistedBrandConfig,
} from '../server/projectBrandStore.ts';

import {
  ICONOGRAPHY_RULES,
  matchIconographyRuleFromText,
  formatIconographyRulesForPrompt,
  suggestCleanTurkishArchiveNameDeterministic,
  buildIntakeClassifierSystemInstruction,
  buildIntakeVisionSystemInstruction,
  buildArchiveCleanNamesSystemInstruction,
} from '../server/services/mediaIntakeClassifier.ts';

import {
  BLACKDETECT_STAGE1_VF,
  parseBlackdetectStderr,
  parseFrameSignalStatsSummary,
  isDarkLiveInfographicFrame,
  computeBlackCandidateProbeTimestamps,
  auditRenderedOutputMp4,
  postFilterVisionIssues,
  resolveFfmpegBinary,
} from '../server/qualityAuditor.ts';

// 1x1 valid PNG (red pixel) for temp logo tests
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const BELGESELCI_ROOT = path.resolve(import.meta.dirname, '..');

function runFfmpegSync(args: string[]): boolean {
  const bin = resolveFfmpegBinary();
  const res = spawnSync(bin, args, { encoding: 'utf8', timeout: 30_000 });
  return res.status === 0;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'belgeselci_v526_test_'));
  let passed = 0;

  try {
    // =========================================================================
    // 1) YouTube CTA Dynamic Brand Identity & Project Isolation
    // =========================================================================
    {
      assert.equal(YOUTUBE_CTA_VARIANTS.length, 10, 'Must keep all 10 YouTube CTA templates');

      // Generic placeholders must be recognized (empty string is empty, not a named placeholder)
      for (const ph of ['Belgesel Kanalı', 'belgesel kanali', 'Kanal Adı', 'YouTube Kanalı', 'Channel Name']) {
        assert.equal(
          isGenericCtaChannelPlaceholder(ph),
          true,
          `Expected "${ph}" to be detected as generic placeholder`
        );
      }
      assert.equal(isGenericCtaChannelPlaceholder(''), false);
      assert.equal(isGenericCtaChannelPlaceholder('Test Kanalı'), false);

      // Legacy "Belgesel Kanalı" or empty channelName inherits active project brand name
      assert.equal(resolveYoutubeCtaChannelName('Belgesel Kanalı', 'Test Kanalı'), 'Test Kanalı');
      assert.equal(resolveYoutubeCtaChannelName('', 'Test Kanalı'), 'Test Kanalı');
      assert.equal(resolveYoutubeCtaChannelName('Kanal Adı', 'Test Kanalı'), 'Test Kanalı');
      // Explicit user custom override is respected
      assert.equal(resolveYoutubeCtaChannelName('Özel Seri Başlığı', 'Test Kanalı'), 'Özel Seri Başlığı');
      // Fallback when both are empty is generic (never hardcoded to any real channel!)
      const defaultFallback = resolveYoutubeCtaChannelName('');
      assert.equal(defaultFallback, 'Belgesel Kanalı');
      assert.ok(!/s[üu]mer\s+kronikleri/i.test(defaultFallback), 'Must never hardcode a specific channel name');

      // Display title across channel-branded vs action variants
      assert.equal(
        resolveYoutubeCtaDisplayTitle(
          { variantId: 'subscribe_bell', customTitle: 'Belgesel Kanalı' },
          'Test Kanalı'
        ),
        'Test Kanalı'
      );
      assert.equal(
        resolveYoutubeCtaDisplayTitle(
          { variantId: 'subscribe_like_pair', customTitle: '' },
          'Test Kanalı'
        ),
        'Test Kanalı'
      );
      assert.equal(
        resolveYoutubeCtaDisplayTitle(
          { variantId: 'hype_subscribe_bar', customTitle: 'Kanal Adı' },
          'Test Kanalı'
        ),
        'Test Kanalı'
      );
      assert.equal(
        resolveYoutubeCtaDisplayTitle(
          { variantId: 'subscribe_bell', customTitle: 'Özel Kart Adı' },
          'Test Kanalı'
        ),
        'Özel Kart Adı'
      );
      assert.equal(
        resolveYoutubeCtaDisplayTitle(
          { variantId: 'like_support', customTitle: '' },
          'Test Kanalı'
        ),
        'Bu Belgeseli Beğendiniz mi?'
      );
      assert.equal(getYoutubeCtaChannelInitials('Test Kanalı'), 'TK');
      assert.equal(getYoutubeCtaChannelInitials('Kronik'), 'KR');

      // Project-isolated brand store + logo lookup in os.tmpdir()
      const projectsRootDir = path.join(tmpRoot, 'projects');
      const brandAssetsDir = path.join(tmpRoot, 'brand-assets');
      const ctx: BrandStoreContext = {
        projectsRootDir,
        brandAssetsDir,
        brandMusicDir: path.join(brandAssetsDir, 'music'),
        brandCacheDir: path.join(brandAssetsDir, 'cache'),
        globalBrandConfigFile: path.join(brandAssetsDir, 'brand_config.json'),
      };
      const projWithBrand = path.join(projectsRootDir, 'proj-alpha');
      const projWithoutBrand = path.join(projectsRootDir, 'proj-beta');
      fs.mkdirSync(path.join(projWithBrand, 'brand'), { recursive: true });
      fs.mkdirSync(projWithoutBrand, { recursive: true });

      const projLogoPath = path.join(projWithBrand, 'brand', 'channel_logo.png');
      fs.writeFileSync(projLogoPath, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));
      await writeProjectBrandConfig(
        ctx,
        'proj-alpha',
        normalizePersistedBrandConfig({ channelName: 'Test Kanalı' })
      );

      const statusAlpha = await getProjectBrandStatus(ctx, 'proj-alpha', {
        studioDefaults: { defaults: { channelName: 'Varsayılan Stüdyo' }, rawOverrides: {} },
      });
      assert.equal(statusAlpha.defaults.channelName, 'Test Kanalı');
      assert.equal(statusAlpha.hasLogo, true);
      assert.ok(
        statusAlpha.logoUrl && statusAlpha.logoUrl.includes('projectSlug=proj-alpha'),
        `Expected project-scoped logoUrl, got: ${statusAlpha.logoUrl}`
      );
      const foundLogoAlpha = await findProjectOrSharedBrandLogo(ctx, 'proj-alpha');
      assert.equal(foundLogoAlpha?.absPath, projLogoPath);

      const statusBeta = await getProjectBrandStatus(ctx, 'proj-beta');
      assert.equal(statusBeta.hasLogo, false, 'Logo-less project must report hasLogo: false');
      assert.equal(statusBeta.logoUrl, null, 'Logo-less project must not leak broken logoUrl');
      assert.equal(await findProjectOrSharedBrandLogo(ctx, 'proj-beta'), null);

      // v5.2.6-hotfix regression: project has valid logo + legacy placeholder "Belgesel Kanalı" (or empty),
      // while global brand_config.json has real channelName "Örnek Tarih Kanalı" -> MUST inherit global!
      await writeGlobalBrandConfig(
        ctx,
        normalizePersistedBrandConfig({ channelName: 'Örnek Tarih Kanalı' })
      );
      const projLegacyPlaceholder = path.join(projectsRootDir, 'proj-legacy-ph');
      fs.mkdirSync(path.join(projLegacyPlaceholder, 'brand'), { recursive: true });
      fs.writeFileSync(
        path.join(projLegacyPlaceholder, 'brand', 'channel_logo.png'),
        Buffer.from(SAMPLE_PNG_BASE64, 'base64')
      );
      fs.writeFileSync(
        path.join(projLegacyPlaceholder, 'brand_config.json'),
        JSON.stringify({ channelName: 'Belgesel Kanalı', introEnabled: true }),
        'utf8'
      );
      const statusLegacyPh = await getProjectBrandStatus(ctx, 'proj-legacy-ph');
      assert.equal(statusLegacyPh.hasLogo, true);
      assert.equal(
        statusLegacyPh.channelName,
        'Örnek Tarih Kanalı',
        'Legacy "Belgesel Kanalı" in project brand_config MUST NOT mask global channelName'
      );
      assert.equal(statusLegacyPh.defaults.channelName, 'Örnek Tarih Kanalı');

      // Empty channelName in project brand_config also inherits global channelName
      const projEmptyName = path.join(projectsRootDir, 'proj-empty-name');
      fs.mkdirSync(projEmptyName, { recursive: true });
      fs.writeFileSync(
        path.join(projEmptyName, 'brand_config.json'),
        JSON.stringify({ channelName: '', introEnabled: true }),
        'utf8'
      );
      const statusEmptyName = await getProjectBrandStatus(ctx, 'proj-empty-name');
      assert.equal(statusEmptyName.channelName, 'Örnek Tarih Kanalı');
      assert.equal(statusEmptyName.defaults.channelName, 'Örnek Tarih Kanalı');

      // Key alias support (`brandName` in project brand_config.json)
      const projAliasKey = path.join(projectsRootDir, 'proj-alias-key');
      fs.mkdirSync(projAliasKey, { recursive: true });
      fs.writeFileSync(
        path.join(projAliasKey, 'brand_config.json'),
        JSON.stringify({ brandName: 'Arşiv Belgesel', introEnabled: true }),
        'utf8'
      );
      const statusAliasKey = await getProjectBrandStatus(ctx, 'proj-alias-key');
      assert.equal(statusAliasKey.channelName, 'Arşiv Belgesel');
      assert.equal(statusAliasKey.defaults.channelName, 'Arşiv Belgesel');

      // timeline.json brandPackaging fallback when neither project nor global brand_config has a real channelName
      const isolatedCtx: BrandStoreContext = {
        projectsRootDir: path.join(tmpRoot, 'iso-projects'),
        brandAssetsDir: path.join(tmpRoot, 'iso-brand'),
        brandMusicDir: path.join(tmpRoot, 'iso-brand', 'music'),
        brandCacheDir: path.join(tmpRoot, 'iso-brand', 'cache'),
        globalBrandConfigFile: path.join(tmpRoot, 'iso-brand', 'brand_config.json'),
      };
      const projTimelineFallback = path.join(isolatedCtx.projectsRootDir, 'proj-timeline-fb');
      fs.mkdirSync(projTimelineFallback, { recursive: true });
      fs.writeFileSync(
        path.join(projTimelineFallback, 'timeline.json'),
        JSON.stringify({
          title: 'Bölüm Başlığı Asla Kanal Adı Olmamalı',
          brandPackaging: { brandName: 'Timeline Marka Kanalı' },
        }),
        'utf8'
      );
      const statusTimelineFb = await getProjectBrandStatus(isolatedCtx, 'proj-timeline-fb');
      assert.equal(statusTimelineFb.channelName, 'Timeline Marka Kanalı');
      assert.equal(statusTimelineFb.defaults.channelName, 'Timeline Marka Kanalı');

      // Frontend helper pickFirstRealCtaChannelName skips legacy placeholders
      assert.equal(
        pickFirstRealCtaChannelName('Belgesel Kanalı', 'Kanal Adı', 'Örnek Tarih Kanalı'),
        'Örnek Tarih Kanalı'
      );
      assert.equal(
        pickFirstRealCtaChannelName('Belgesel Stüdyosu', 'Documentary Channel'),
        ''
      );

      // Verify UI components wire logoUrl & channelName with broken-img-free onError fallback and 0 hardcoded channel
      const modalSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'YoutubeCtaManagerModal.tsx'),
        'utf8'
      );
      const timelineSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step2Timeline.tsx'),
        'utf8'
      );
      const exportSrc = fs.readFileSync(
        path.join(BELGESELCI_ROOT, 'src', 'components', 'Step3Export.tsx'),
        'utf8'
      );
      const appSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'src', 'App.tsx'), 'utf8');

      assert.ok(modalSrc.includes('logoUrl?: string | null'), 'YoutubeCtaManagerModal must accept logoUrl');
      assert.ok(modalSrc.includes('onError={() => setLogoImgError(true)}'), 'Must guard against broken <img>');
      assert.ok(modalSrc.includes('resolveYoutubeCtaChannelName'), 'Modal must use shared channel name resolver');
      assert.ok(timelineSrc.includes('brandLogoUrl'), 'Step2Timeline must pass brandLogoUrl to live overlay');
      assert.ok(exportSrc.includes('onProjectBrandLogoUrlChange'), 'Step3Export must sync logoUrl changes');
      assert.ok(appSrc.includes('activeProjectBrandLogoUrl'), 'App must keep live activeProjectBrandLogoUrl state');

      for (const [label, text] of [
        ['youtubeCtaCatalog.ts', fs.readFileSync(path.join(BELGESELCI_ROOT, 'src', 'utils', 'youtubeCtaCatalog.ts'), 'utf8')],
        ['YoutubeCtaManagerModal.tsx', modalSrc],
        ['projectBrandStore.ts', fs.readFileSync(path.join(BELGESELCI_ROOT, 'server', 'projectBrandStore.ts'), 'utf8')],
      ]) {
        assert.equal(
          /s[üu]mer\s+kronikleri/i.test(text),
          false,
          `${label} MUST NOT hardcode "Sümer Kronikleri"`
        );
      }

      console.log('PASS [1/5]: YouTube CTA dynamic brand identity, project isolation, placeholder inheritance & logo fallback verified');
      passed += 1;
    }

    // =========================================================================
    // 2) media-library/.gitignore Shield & Root .gitignore Verification
    // =========================================================================
    {
      const mlIgnorePath = path.join(REPO_ROOT, 'media-library', '.gitignore');
      const rootIgnorePath = path.join(REPO_ROOT, '.gitignore');
      assert.ok(fs.existsSync(mlIgnorePath), 'media-library/.gitignore must exist');
      const mlIgnore = fs.readFileSync(mlIgnorePath, 'utf8');
      const mlLines = mlIgnore
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));

      const requiredEntries = [
        '**/*.jpg',
        '**/*.jpeg',
        '**/*.png',
        '**/*.webp',
        '**/*.gif',
        '**/*.bmp',
        '**/*.tif',
        '**/*.tiff',
        '**/*.mp4',
        '**/*.mov',
        '**/*.webm',
        '**/*.mkv',
        '**/*.avi',
        '**/*.m4v',
        '**/*.mp3',
        '**/*.wav',
        '**/*.m4a',
        'local_library.json',
        '*.cache.json',
        'Thumbs.db',
        '.DS_Store',
        '!.gitignore',
      ];
      for (const req of requiredEntries) {
        assert.ok(mlLines.includes(req), `media-library/.gitignore missing required entry: ${req}`);
      }

      const rootIgnore = fs.readFileSync(rootIgnorePath, 'utf8');
      const rootLines = rootIgnore
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#'));
      assert.equal(
        rootLines.some((l) => /^media-library\/?(\*)?$/.test(l) || l === 'media-library/.gitignore'),
        false,
        'Root .gitignore must NOT ignore media-library/.gitignore'
      );

      console.log('PASS [2/5]: media-library/.gitignore binary/cache shield & root .gitignore tracking verified');
      passed += 1;
    }

    // =========================================================================
    // 3) Iconography Catalog (ICONOGRAPHY_RULES) & Harness Integration
    // =========================================================================
    {
      assert.ok(ICONOGRAPHY_RULES.length >= 2, 'ICONOGRAPHY_RULES must define at least 2 catalog rules');
      const prophetRule = ICONOGRAPHY_RULES.find((r) => r.id === 'islamic_prophet_halo_back');
      const shebaRule = ICONOGRAPHY_RULES.find((r) => r.id === 'queen_of_sheba_crystal_palace');
      assert.ok(prophetRule, 'Must include islamic_prophet_halo_back rule');
      assert.ok(shebaRule, 'Must include queen_of_sheba_crystal_palace rule');
      assert.equal(shebaRule.qaAnachronismExemption, true);

      // Text matching (Turkish & English)
      assert.equal(
        matchIconographyRuleFromText('Arkadan resmedilen ve yüzü nur ışık halesi ile kaplı figür')?.id,
        'islamic_prophet_halo_back'
      );
      assert.equal(
        matchIconographyRuleFromText('back_view_figure_radiant_halo_light.png')?.id,
        'islamic_prophet_halo_back'
      );
      assert.equal(
        matchIconographyRuleFromText('Antik sarayda cam taban üzerinde yürüyen kadın figürü')?.id,
        'queen_of_sheba_crystal_palace'
      );
      assert.equal(
        matchIconographyRuleFromText('queen_of_sheba_crystal_palace_glass_floor.jpg')?.id,
        'queen_of_sheba_crystal_palace'
      );
      assert.equal(
        matchIconographyRuleFromText('Göbeklitepe Neolitik T biçimli taş sütun')?.id,
        'gobeklitepe_neolithic_tas_tepeler'
      );
      assert.equal(
        matchIconographyRuleFromText('Sıradan boş gri taş duvar dokusu'),
        null
      );

      // Deterministic Turkish archive naming
      const prophetSuggestion = suggestCleanTurkishArchiveNameDeterministic({
        id: 'ico-1',
        filename: 'back_view_radiant_halo_figure_9a8b7c6d.png',
        titleTr: 'Arkadan nur halesi kaplı figür',
      });
      assert.equal(prophetSuggestion.titleTr, 'Hazreti Muhammed');
      assert.equal(prophetSuggestion.suggestedFilename, 'hazreti_muhammed_nur_temsili.png');
      assert.equal(prophetSuggestion.era, 'Orta Çağ');

      const shebaSuggestion = suggestCleanTurkishArchiveNameDeterministic({
        id: 'ico-2',
        filename: 'ancient_palace_woman_walking_glass_floor_1234abcd.jpg',
        titleTr: 'Antik sarayda cam taban üzerinde yürüyen kadın',
      });
      assert.equal(shebaSuggestion.titleTr, 'Sebe Melikesi Belkıs ve Billur Köşk');
      assert.equal(shebaSuggestion.suggestedFilename, 'sebe_melikesi_belkis_billur_kosk.jpg');
      assert.equal(shebaSuggestion.category, 'Antik_Mimari');

      // Prompt injection across all 3 classifier/cleanup instructions
      const promptBlock = formatIconographyRulesForPrompt('intake');
      assert.ok(promptBlock.includes('Hazreti Muhammed') && promptBlock.includes('Billur Köşk'));
      for (const inst of [
        buildIntakeClassifierSystemInstruction(['mimari_tapinak']),
        buildIntakeVisionSystemInstruction(['mimari_tapinak']),
        buildArchiveCleanNamesSystemInstruction(),
      ]) {
        assert.ok(inst.includes('islamic_prophet_halo_back'), 'System instruction must include prophet iconography rule');
        assert.ok(inst.includes('queen_of_sheba_crystal_palace'), 'System instruction must include Billur Köşk iconography rule');
      }

      // Harness files 03_curator.md & 04_qa_auditor.md
      const curatorMd = fs.readFileSync(path.join(REPO_ROOT, 'harnesses', '03_curator.md'), 'utf8');
      const qaMd = fs.readFileSync(path.join(REPO_ROOT, 'harnesses', '04_qa_auditor.md'), 'utf8');
      assert.ok(curatorMd.includes('Hazreti Muhammed') && curatorMd.includes('Billur Köşk'));
      assert.ok(/İslam dışı/i.test(curatorMd), '03_curator.md must block leakage into non-Islamic documentaries');
      assert.ok(qaMd.includes('Hazreti Muhammed') && qaMd.includes('Billur Köşk'));
      assert.ok(/modern cam/i.test(qaMd), '04_qa_auditor.md must exempt Billur Köşk glass floor from modern-glass anachronism');

      // postFilterVisionIssues Billur Köşk exemption check
      const billurScene = {
        index: 4,
        title: 'Sebe Melikesi Belkıs ve Billur Köşk',
        matchedExcerpt: 'Belkıs Hz. Süleymanın sarayında şeffaf cam taban üzerinde yürüdü.',
      };
      const filteredRes = postFilterVisionIssues({
        scene: billurScene,
        issues: [
          {
            id: 'vis-1',
            sceneIndex: 4,
            severity: 'critical',
            category: 'anachronism',
            source: 'vision',
            visualObservation: 'Antik sarayda şeffaf cam taban görünüyor.',
            evidence: 'Modern cam ve modern mimari anakronizmi tespit edildi.',
            fixHint: 'Cam zemini taş ile değiştir.',
          },
          {
            id: 'vis-2',
            sceneIndex: 4,
            severity: 'critical',
            category: 'anachronism',
            source: 'vision',
            visualObservation: 'Arka planda akıllı telefon tutan turist görünüyor.',
            evidence: 'Modern teknoloji sızıntısı.',
            fixHint: 'Görseli yeniden üret.',
          },
        ],
      });
      assert.equal(filteredRes.filtered.length, 1);
      assert.equal(filteredRes.filtered[0].reason, 'crystal_palace_iconography_exemption');
      assert.equal(filteredRes.kept.length, 1);
      assert.equal(filteredRes.kept[0].id, 'vis-2');

      console.log('PASS [3/5]: Iconography Catalog (Hazreti Muhammed & Billur Köşk), harnesses & QA anachronism exemption verified');
      passed += 1;
    }

    // =========================================================================
    // 4) Final MP4 Ölç 2-Stage blackdetect + signalstats Dark Infographic Fix
    // =========================================================================
    {
      assert.ok(
        BLACKDETECT_STAGE1_VF.includes('pix_th=0.06') && BLACKDETECT_STAGE1_VF.includes('pic_th=0.99'),
        `BLACKDETECT_STAGE1_VF must use pix_th=0.06 and pic_th=0.99, got: ${BLACKDETECT_STAGE1_VF}`
      );

      // Pure blackdetect stderr parser
      const parsedCands = parseBlackdetectStderr(
        '[blackdetect @ 0x1] black_start:2.04 black_end:3.28 black_duration:1.24\n' +
          '[blackdetect @ 0x1] black_start:10.00 black_end:10.24 black_duration:0.24\n'
      );
      assert.equal(parsedCands.length, 2);
      assert.deepEqual(parsedCands[0], { startSec: 2.04, endSec: 3.28, durationSec: 1.24 });

      // Pure signalstats parser & live-vs-dead classifier
      const deadStats = parseFrameSignalStatsSummary([
        'frame:0    pts:0       pts_time:2.500',
        'lavfi.signalstats.YMIN=16',
        'lavfi.signalstats.YLOW=16',
        'lavfi.signalstats.YAVG=16.0',
        'lavfi.signalstats.YHIGH=16',
        'lavfi.signalstats.YMAX=16',
        'lavfi.signalstats.SATMAX=0',
      ].join('\n'));
      assert.ok(deadStats);
      assert.equal(isDarkLiveInfographicFrame(deadStats), false, 'Pure dead black MUST NOT be classified as live infographic');

      const liveDarkStats = parseFrameSignalStatsSummary([
        'frame:0    pts:0       pts_time:2.500',
        'lavfi.signalstats.YMIN=16',
        'lavfi.signalstats.YLOW=16',
        'lavfi.signalstats.YAVG=18.4',
        'lavfi.signalstats.YHIGH=20',
        'lavfi.signalstats.YMAX=218',
        'lavfi.signalstats.SATMAX=46',
      ].join('\n'));
      assert.ok(liveDarkStats);
      assert.equal(isDarkLiveInfographicFrame(liveDarkStats), true, 'Dark background with bright text (YMAX=218) MUST be classified as live infographic');
      assert.equal(isDarkLiveInfographicFrame(null), false, 'Null stats fallback MUST preserve black alarm');

      const shortProbes = computeBlackCandidateProbeTimestamps(4.9, 5.15, 20);
      assert.equal(shortProbes.length, 1);
      const longProbes = computeBlackCandidateProbeTimestamps(2.0, 3.4, 20);
      assert.equal(longProbes.length, 3);

      // Safe fallback test: if Stage-2 ffmpeg signalstats fails, genuine black alarm is kept!
      const dummyMp4 = path.join(tmpRoot, 'dummy.mp4');
      fs.writeFileSync(dummyMp4, Buffer.from('00000018667479706d703432', 'hex'));
      const fallbackAudit = await auditRenderedOutputMp4({
        mp4Path: dummyMp4,
        probeRunner: async () => ({
          code: 0,
          stdout: Buffer.from(
            JSON.stringify({
              streams: [
                { codec_type: 'video', duration: '10.0' },
                { codec_type: 'audio', duration: '10.0' },
              ],
              format: { duration: '10.0' },
            })
          ),
          stderr: '',
        }),
        loudnessRunner: async () => ({
          code: 0,
          stdout: Buffer.alloc(0),
          stderr: 'Summary:\n  Integrated loudness:\n    I: -14.0 LUFS\n  True peak:\n    Peak: -1.5 dBFS\n',
        }),
        blackdetectRunner: async () => ({
          code: 0,
          stdout: Buffer.alloc(0),
          stderr: '[blackdetect @ 0x1] black_start:2.0 black_end:3.4 black_duration:1.4\n',
        }),
        blackVerifyRunner: async () => ({
          code: 1,
          stdout: Buffer.alloc(0),
          stderr: 'simulated verify failure',
        }),
        deadFrameRunner: async () => ({ code: 0, stdout: Buffer.alloc(0), stderr: '' }),
      });
      const fallbackBlackCheck = fallbackAudit.checks.find((c) => c.id === 'black_frames');
      assert.ok(fallbackBlackCheck);
      assert.equal(
        fallbackBlackCheck.status,
        'warn',
        'When Stage-2 signalstats fails, alarm must safely stay active'
      );

      // Real FFmpeg synthetic MP4 integration test (pure black vs dark-bg bright-graphic infographic)
      const pureBlackMp4 = path.join(tmpRoot, 'synthetic_pure_black.mp4');
      const darkInfographicMp4 = path.join(tmpRoot, 'synthetic_dark_infographic.mp4');

      // Video A: 0..2s warm slate -> 2..3.4s PURE BLACK (0x000000) -> 3.4..5.4s warm slate
      const madeBlack = runFfmpegSync([
        '-y',
        '-f', 'lavfi', '-i', 'color=c=0x446688:s=640x360:r=25:d=2.0',
        '-f', 'lavfi', '-i', 'color=c=0x000000:s=640x360:r=25:d=1.4',
        '-f', 'lavfi', '-i', 'color=c=0x446688:s=640x360:r=25:d=2.0',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=5.4',
        '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
        '-map', '[v]', '-map', '3:a',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
        '-c:a', 'aac', '-shortest',
        pureBlackMp4,
      ]);
      assert.equal(madeBlack, true, 'Failed to synthesize pure black test MP4 with ffmpeg');

      // Video B: 0..2s warm slate -> 2..3.4s dark #080a0f canvas with bright crisp white+gold graphic bars -> 3.4..5.4s warm slate
      const madeDarkInfo = runFfmpegSync([
        '-y',
        '-f', 'lavfi', '-i', 'color=c=0x446688:s=640x360:r=25:d=2.0',
        '-f', 'lavfi', '-i', 'color=c=0x080a0f:s=640x360:r=25:d=1.4',
        '-f', 'lavfi', '-i', 'color=c=0x446688:s=640x360:r=25:d=2.0',
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=5.4',
        '-filter_complex',
        '[1:v]drawbox=x=180:y=168:w=280:h=8:color=0xffffff@1.0:t=fill,drawbox=x=210:y=188:w=220:h=6:color=0xfbbf24@1.0:t=fill[darkinfo];[0:v][darkinfo][2:v]concat=n=3:v=1:a=0[v]',
        '-map', '[v]', '-map', '3:a',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
        '-c:a', 'aac', '-shortest',
        darkInfographicMp4,
      ]);
      assert.equal(madeDarkInfo, true, 'Failed to synthesize dark infographic test MP4 with ffmpeg');

      // Audit pure black video with real ffprobe + real ffmpeg blackdetect + real Stage-2 signalstats
      const realBlackAudit = await auditRenderedOutputMp4({ mp4Path: pureBlackMp4 });
      const realBlackCheck = realBlackAudit.checks.find((c) => c.id === 'black_frames');
      assert.ok(realBlackCheck);
      assert.ok(
        realBlackCheck.status === 'warn' || realBlackCheck.status === 'fail',
        `Genuine 1.4s pure black MUST trigger alarm, got status=${realBlackCheck.status} (${realBlackCheck.detailTr})`
      );
      assert.ok(
        (realBlackAudit.blackSegments?.length || 0) >= 1,
        'Genuine pure black must populate blackSegments'
      );

      // Audit dark infographic video (full real pipeline) -> 0 false black alarms
      const realDarkAudit = await auditRenderedOutputMp4({ mp4Path: darkInfographicMp4 });
      const realDarkCheck = realDarkAudit.checks.find((c) => c.id === 'black_frames');
      assert.ok(realDarkCheck);
      assert.equal(
        realDarkCheck.status,
        'ok',
        `Dark infographic MUST produce 0 false black alarms, got status=${realDarkCheck.status} (${realDarkCheck.detailTr})`
      );

      // Also force a Stage-1 candidate on darkInfographicMp4 at 2.0..3.4s to prove REAL Stage-2 ffmpeg signalstats dismisses it!
      const forcedStage2Audit = await auditRenderedOutputMp4({
        mp4Path: darkInfographicMp4,
        blackdetectRunner: async () => ({
          code: 0,
          stdout: Buffer.alloc(0),
          stderr: '[blackdetect @ 0x1] black_start:2.00 black_end:3.40 black_duration:1.40\n',
        }),
      });
      const forcedStage2Check = forcedStage2Audit.checks.find((c) => c.id === 'black_frames');
      assert.ok(forcedStage2Check);
      assert.equal(
        forcedStage2Check.status,
        'ok',
        `Real Stage-2 signalstats MUST dismiss dark infographic candidate, got: ${forcedStage2Check.detailTr}`
      );
      assert.ok(
        forcedStage2Check.detailTr.includes('koyu zeminli canlı sahne/infografik'),
        `Expected Stage-2 dismissal note in detailTr, got: ${forcedStage2Check.detailTr}`
      );

      console.log('PASS [4/5]: 2-Stage blackdetect (pix_th=0.06:pic_th=0.99) + real FFmpeg signalstats dark-infographic verification passed');
      passed += 1;
    }

    // =========================================================================
    // 5) Offline User Guide v5.2.6 Invariants & Red-Line Integrity
    // =========================================================================
    {
      const guideHtml = fs.readFileSync(
        path.join(REPO_ROOT, 'docs', 'BELGESEL_STUDYOSU_KULLANIM_KILAVUZU.html'),
        'utf8'
      );
      const externalCdnMatches =
        guideHtml.match(/<(?:script|link)\b[^>]+(?:src|href)\s*=\s*["']https?:\/\//gi) || [];
      assert.equal(externalCdnMatches.length, 0, 'Offline user guide MUST have 0 external CDN links');
      const inlineSvgCount = (guideHtml.match(/<svg\b/gi) || []).length;
      assert.ok(inlineSvgCount >= 9, `Offline user guide must keep >= 9 inline <svg>, got ${inlineSvgCount}`);
      assert.ok(guideHtml.includes('v4.8.2'), 'Offline user guide must preserve v4.8.2');
      assert.ok(guideHtml.includes('(00:23)'), 'Offline user guide must preserve (00:23)');
      assert.ok(guideHtml.includes('v5.2.6'), 'Offline user guide must document v5.2.6');

      // Red-line check: BRAND_INTRO_CACHE_VERSION = 'v4.8.2' & allowFlashFallback: false untouched
      const serverSrc = fs.readFileSync(path.join(BELGESELCI_ROOT, 'server.ts'), 'utf8');
      assert.ok(
        serverSrc.includes("BRAND_INTRO_CACHE_VERSION = 'v4.8.2'"),
        'BRAND_INTRO_CACHE_VERSION must stay v4.8.2'
      );
      assert.ok(
        serverSrc.includes('allowFlashFallback') && !/allowFlashFallback:\s*true/.test(serverSrc),
        'allowFlashFallback: false rule must remain untouched'
      );

      console.log(
        `PASS [5/5]: Offline guide verified (0 CDN, ${inlineSvgCount} inline <svg>, v4.8.2, (00:23), v5.2.6) & red-lines intact`
      );
      passed += 1;
    }

    console.log(`\nALL ${passed}/5 v5.2.6 TS TESTS PASSED.`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

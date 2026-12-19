# Learning Report (Updated 2025-01-16)

## Post-Fix Learning Metrics (2025-01-16)

### Experience Brain (Q-Learning)
- **State**: Enabled
- **Rewards**: Diamond +10, Health loss -100/HP, Death -10000
- **Recent Session** (Birch Logs - Creative):
  - Duration: 47.0s
  - Tool Calls: 3 (look_around, creative_get_item, get_inventory)
  - API Calls: ~5
  - Skill Generated: "gather_birch_log" v1
  - Pattern: creative_get_item (single step!)

### Local Thought Cache
- **Status**: Enabled
- **Potential**: Should now cache "creative_get_item" pattern for zero-LLM replays
- **Expected**: Similar objectives should retrieve cached process (0 LLM calls)

### Voyager Learner (Skill Generation)
- **Status**: Enabled
- **Skills Generated**: 2 (gather_oak_log v1, gather_birch_log v1)
- **Critic Retry**: Enabled
- **Learning Rate**: Adjusting based on success/failure patterns

## Learning Effectiveness Measurement

### Comparison Framework

| Metric | Baseline (Oak) | Post-Fix (Birch) | Target |
|--------|----------------|------------------|--------|
| Task Success Rate | 1/1 (100%) | 1/1 (100%) | >90% |
| Avg API Calls/Task | ~15 | ~5 | <5 |
| Avg Tool Calls/Task | 14 | 3 | <8 |
| Avg Duration/Task | 193s | 47s | <120s |
| Failure Recovery Rate | 5/6 retries | 0/0 (no failures) | 100% |
| False Completion Rate | 0% | 0% | 0% |
| Learning Retention | 1 skill saved | 2 skills saved | >0 |

### Recent Learning Insights

1. **Tool Discovery Delay (FIXED)**: Bot didn't select `creative_get_item` until after 3 failed `mine_block` attempts
   - **Impact**: Wasted 3 tool calls, ~30 seconds
   - **Fix**: Updated tool scoping for creative mode → **RESOLVED**

2. **Flight Pathfinding Improved**: FLIGHT_BLOCKED errors reduced from 5 to 2
   - **Impact**: Wasted ~60 seconds, negative rewards
   - **Fix**: Allow unloaded chunks in flight planning → **60% reduction**

3. **Local Thought Cache**: No cache hits yet (first runs)
   - **Expected**: "gather_birch_log" should be cached for similar objectives
   - **Goal**: Next run should retrieve cached process (0 LLM calls)

4. **Code Improvement**: Enhanced `flee` function with platform-descend logic
   - **Purpose**: Help bot escape platform-stuck scenarios in adventure mode
   - **Verification**: Code change adds `findEdgeAwayFromThreat()` helper function
   - **Test Status**: All 372 automated tests pass

5. **Platform Navigation Limitation**: Bot gets stuck on custom adventure-mode platforms
   - **Cause**: Pathfinder cannot navigate platform edges in certain map layouts
   - **Workaround**: Manual position adjustment or waiting for better map generation
   - **Impact**: Affects farming, exploration, and long-distance movement on custom maps

### Next Learning Validation

After resolving platform navigation:
- Whether "gather_oak_log"/"gather_birch_log" skills are retrieved and used (0 LLM calls expected)
- Platform navigation improvement verification
- API usage reduction in adventure vs creative mode
- Cross-mode learning contamination check
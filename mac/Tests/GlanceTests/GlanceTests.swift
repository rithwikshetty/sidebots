import Foundation
import Testing

/// The Today widget's rules, which are client/today.ts's.
struct GlanceTests {
  private func glance(_ agents: String) throws -> Glance {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return Glance(try decoder.decode([SidebotsAgent].self, from: Data(agents.utf8)))
  }

  @Test func putsWhatHasWaitedLongestFirstThenWhatFailed() throws {
    let glance = try glance("""
      [{"id":"a","name":"Ruby","avatar_id":"ruby","color":"#112233","hidden":false,
        "attention":{"id":"m1","ask":"waiting","body":"long","created_at":3000,"job_id":null,"question":{"kind":"command","title":"Run a command","what":"Delete old logs"}},
        "failed_job":{"id":"j1","title":"Check the mail","next_at":null,"last_run_at":9000}},
       {"id":"b","name":"Max","avatar_id":"max","color":null,"hidden":false,
        "attention":{"id":"m2","ask":"waiting","body":"x","created_at":1000,"job_id":null,"question":{"kind":"choice","title":"Pick","what":"Which flight?"}}},
       {"id":"c","name":"Kit","avatar_id":"kit","color":null,"hidden":false,
        "attention":{"id":"m3","ask":null,"body":"The run stopped.","created_at":5000,"job_id":"j2"},
        "failed_job":{"id":"j2","title":"Already told","next_at":null,"last_run_at":5000}}]
      """)
    #expect(glance.needs.map(\.id) == ["m2", "m1", "j1", "m3"])
    #expect(glance.needs.map(\.state) == ["Needs your answer", "Needs your OK", "Job failed", "Didn't finish"])
    #expect(glance.needs[1].text == "Delete old logs")
    #expect(glance.next == nil)
  }

  @Test func prefersTheNextBriefOverASoonerJob() throws {
    let jobs = """
      [{"id":"a","name":"Ruby","avatar_id":"ruby","color":null,"hidden":false,"next_job":{"id":"j1","title":"Morning brief","next_at":9000,"last_run_at":null}},
       {"id":"b","name":"Max","avatar_id":"max","color":null,"hidden":false,"next_job":{"id":"j2","title":"Water the plants","next_at":4000,"last_run_at":null}}]
      """
    #expect(try glance(jobs).next?.id == "j1")
    #expect(try glance(jobs.replacingOccurrences(of: "Morning brief", with: "Sums")).next?.id == "j2")
    #expect(try glance(jobs).needs.isEmpty)
  }
}

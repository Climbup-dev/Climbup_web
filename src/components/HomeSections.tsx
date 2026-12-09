"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import { useState, useEffect } from "react";
import { 
  CheckCircle2, 
  Play, 
  Sparkles, 
  BookOpen, 
  Star, 
  Clock, 
  Layers, 
  FileCheck, 
  ArrowRight
} from "lucide-react";

import { useAuth } from "@/hooks/useAuth";
import { fetchAllCourses } from "@/lib/courses/coursesService";
import { Course } from "@/types/courses";
import "@/styles/HomeSections.css";

type EntryMode = "login" | "register";

const AuthModal = dynamic(() => import("@/components/AuthModal"), {
  ssr: false,
  loading: () => null,
});

export default function HomeSections() {
  const { currentUser, loading } = useAuth();
  const [authOpen, setAuthOpen] = useState(false);
  const [entryMode, setEntryMode] = useState<EntryMode>("login");
  const [courses, setCourses] = useState<Course[]>([]);
  const [loadingCourses, setLoadingCourses] = useState(true);

  useEffect(() => {
    let isMounted = true;
    async function loadLiveCourses() {
      setLoadingCourses(true);
      try {
        const live = await fetchAllCourses();
        if (isMounted) {
          setCourses(Array.isArray(live) ? live : []);
        }
      } catch (err) {
        console.warn("HomeSections fetchAllCourses fallback:", err);
      } finally {
        if (isMounted) setLoadingCourses(false);
      }
    }
    loadLiveCourses();
    return () => { isMounted = false; };
  }, []);

  const openAuth = (mode: EntryMode) => {
    setEntryMode(mode);
    setAuthOpen(true);
  };

  const displayedCourses = courses;

  return (
    <div className="homeSections">
      {/* ── Section 1: Featured Courses ── */}
      <section className="featuredCoursesSection" id="featured-courses">
        <div className="featuredSectionContainer">
          <div className="featuredSectionIntro">
            <span className="featuredSectionLabel">
              Practical Skills Over Rote Learning
            </span>
            <h2 className="featuredSectionTitle">
              Hands-on Project Learning Paths
            </h2>
            <p className="featuredSectionDesc">
              Writing real code, resolving runtime errors, and building functional applications is how true developers are made. Theory gives definitions — building projects gives real engineering intuition.
            </p>
          </div>

          {/* Course Cards Grid - Perfectly Centered on Mobile, Tablet & PC */}
          {loadingCourses ? (
            <div style={{ textAlign: "center", padding: "48px 20px", color: "#475569" }}>
              <div style={{
                width: "40px",
                height: "40px",
                borderRadius: "50%",
                border: "3px solid rgba(37, 99, 235, 0.15)",
                borderTopColor: "#2563eb",
                animation: "spin 0.85s linear infinite",
                margin: "0 auto 14px"
              }} />
              <p style={{ margin: 0, fontSize: "14.5px", fontWeight: 600 }}>Loading featured courses...</p>
            </div>
          ) : displayedCourses.length === 0 ? (
            <div style={{
              maxWidth: "560px",
              margin: "0 auto",
              background: "#ffffff",
              border: "1px solid #bfdbfe",
              borderRadius: "20px",
              padding: "40px 28px",
              textAlign: "center",
              boxShadow: "0 14px 36px rgba(15, 23, 42, 0.06)"
            }}>
              <BookOpen size={42} color="#2563eb" style={{ margin: "0 auto 14px", opacity: 0.8 }} />
              <h3 style={{ fontSize: "20px", fontWeight: 800, color: "#0f172a", margin: "0 0 8px" }}>
                New Courses Launching Soon
              </h3>
              <p style={{ fontSize: "14.5px", color: "#475569", lineHeight: "1.6", margin: 0 }}>
                Fresh hands-on video courses and live workshops are being prepared for launch. Stay tuned!
              </p>
            </div>
          ) : (
          <div className="featuredCoursesGrid">
            {displayedCourses.map((course) => (
              <div key={course.id} className="featuredCourseCard">
                {/* Course Thumbnail */}
                <div className="featuredThumbnailWrapper">
                  <Image
                    src={course.thumbnail}
                    alt={course.title}
                    fill
                    sizes="(max-width: 768px) 100vw, 400px"
                    className="featuredThumbnailImg"
                  />
                  <div className="featuredThumbnailOverlay" />

                  <span className="featuredCategoryBadge">
                    {course.category}
                  </span>

                  <span className="featuredLevelBadge">
                    {course.level}
                  </span>
                </div>

                {/* Course Body */}
                <div className="featuredCardBody">
                  <div className="featuredRatingRow">
                    <div className="featuredRatingGroup">
                      <Star size={15} color="#f59e0b" fill="#f59e0b" />
                      <strong>{course.rating}</strong>
                      <span className="featuredReviewsCount">
                        ({course.reviewsCount.toLocaleString()} reviews)
                      </span>
                    </div>

                    <span className="featuredLearnersCount">
                      {course.studentsEnrolled?.toLocaleString() || "1,200+"} learners
                    </span>
                  </div>

                  <h3 className="featuredCardTitle">
                    {course.title}
                  </h3>

                  <p className="featuredCardTagline">
                    {course.tagline}
                  </p>

                  {/* Metadata Row */}
                  <div className="featuredMetadataRow">
                    <span className="featuredMetaItem">
                      <Clock size={14} /> {course.duration}
                    </span>
                    <span className="featuredMetaItem">
                      <Layers size={14} /> {course.totalLessons} Lessons
                    </span>
                    <span className="featuredMetaItem">
                      <FileCheck size={14} /> {course.assignments.length} Assignments
                    </span>
                  </div>

                  {/* Action Button */}
                  {currentUser ? (
                    <Link
                      href={`/courses/${course.id}`}
                      className="featuredActionBtn"
                    >
                      Enter Classroom & Projects <ArrowRight size={15} />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openAuth("register")}
                      className="featuredActionBtn"
                    >
                      Login to Enter Classroom <ArrowRight size={15} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          )}

          <div style={{ textAlign: "center", marginTop: "40px" }}>
            <Link
              href="/courses"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                padding: "12px 28px",
                background: "linear-gradient(135deg, #3b82f6, #1d4ed8)",
                color: "#ffffff",
                fontWeight: 800,
                fontSize: "15px",
                borderRadius: "12px",
                textDecoration: "none",
                boxShadow: "0 0 25px rgba(37, 99, 235, 0.35)",
              }}
            >
              Browse All Peer Courses <ArrowRight size={16} />
            </Link>
          </div>
        </div>
      </section>



      {(authOpen) && (
        <AuthModal
          key={entryMode}
          open={authOpen}
          initialMode={entryMode}
          onClose={() => setAuthOpen(false)}
        />
      )}
    </div>
  );
}
